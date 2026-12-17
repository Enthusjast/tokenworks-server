# 直接用 YubiKey PIV 槽里的私钥签 signtool /dg 生成的摘要（见 docs/ops/CODESIGN-RUNNER.md）。
# 不经过 Windows 智能卡驱动：那条路每次签名都弹 PIN，而签名槽的 PIN 策略是 NEVER。
# 用法：python -I ci/yubikey-sign.py --slot 83 --sha1 <证书指纹> --export-cert <cert.cer> [<file>.dig ...]
#   核对槽里证书的指纹，导出证书供 signtool /dg 使用，再把每个 .dig 签成 .dig.signed。
import argparse
import base64
import sys

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import Prehashed
from ykman.device import list_all_devices
from yubikit.core.smartcard import SmartCardConnection
from yubikit.piv import KEY_TYPE, SLOT, PivSession


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--slot', required=True)
    parser.add_argument('--sha1', required=True)
    parser.add_argument('--export-cert', required=True)
    parser.add_argument('digests', nargs='*')
    args = parser.parse_args()
    slot = SLOT(int(args.slot, 16))
    want = args.sha1.lower()

    matches = []
    for device, info in list_all_devices():
        with device.open_connection(SmartCardConnection) as connection:
            try:
                cert = PivSession(connection).get_certificate(slot)
            except Exception:
                continue
            if cert.fingerprint(hashes.SHA1()).hex() == want:
                matches.append((device, info, cert))
    if len(matches) != 1:
        sys.exit(f'Expected one YubiKey with certificate {args.sha1} in slot {args.slot}, found {len(matches)}')
    device, info, cert = matches[0]
    with open(args.export_cert, 'wb') as out:
        out.write(cert.public_bytes(serialization.Encoding.DER))
    # 证书主体由 codesign.ps1 显示：这里的中文经控制台编码转换会乱码。
    print(f'YubiKey {info.serial}, slot {args.slot}: certificate {args.sha1.upper()}')

    public_key = cert.public_key()
    key_type = KEY_TYPE.from_public_key(public_key)
    algorithm = Prehashed(hashes.SHA256())
    with device.open_connection(SmartCardConnection) as connection:
        piv = PivSession(connection)
        for path in args.digests:
            with open(path, 'rb') as source:
                digest = base64.b64decode(source.read())
            if len(digest) != 32:
                sys.exit(f'{path}: expected a SHA-256 digest (signtool /fd sha256), got {len(digest)} bytes')
            if isinstance(public_key, rsa.RSAPublicKey):
                signature = piv.sign(slot, key_type, digest, algorithm, padding.PKCS1v15())
                public_key.verify(signature, digest, padding.PKCS1v15(), algorithm)
            else:
                # 卡返回 DER 编码的 ECDSA 签名，正是 PKCS#7 SignerInfo 里的格式。
                signature = piv.sign(slot, key_type, digest, algorithm)
                public_key.verify(signature, digest, ec.ECDSA(algorithm))
            with open(path + '.signed', 'wb') as out:
                out.write(base64.b64encode(signature))
    print(f'Signed {len(args.digests)} digest(s)')


if __name__ == '__main__':
    main()
