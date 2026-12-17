import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {softwareUpdateSource,verifiedSoftwareRelease} from '../lib/software-update-protocol.mjs'

// Synthetic keys only. Cases retain the school Go updater's signature, expiry,
// release-prefix and rollback checks while distinguishing NSIS from legacy ZIP.
export function fixture(target='windows-amd64') {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const source=softwareUpdateSource({manifestURL:`https://updates.example/school/stable/latest-${target}.json`,
    publicKey:publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64'),distribution:'tokenworks'})
  const mac=target==='darwin-arm64'
  const fileName=target==='linux-x64'?'TokenWorks-0.2.109-linux-x86_64.AppImage':mac?'TokenWorks-0.2.109-mac-arm64.zip':'TokenWorks-0.2.109-win-x64.exe'
  const artifact={flavor:target==='linux-x64'?'appimage':mac?'zip':'offline',shell:'electron',fileName,bytes:123,
    sha256:createHash('sha256').update('synthetic installer').digest('hex'),
    ...(mac?{sha512:createHash('sha512').update('synthetic installer').digest('base64')}:{}),
    url:`https://updates.example/school/stable/${mac?'mac-arm64':'0.2.109'}/${fileName}`}
  const manifest={schemaVersion:1,distribution:'tokenworks',channel:'stable',target,version:'0.2.109',
    publishedAt:'2026-11-05T00:00:00Z',expiresAt:'2026-12-05T00:00:00Z',artifacts:[artifact]}
  const options={source,selectedChannel:'stable',currentVersion:'0.2.108',highestVersion:null,now:Date.parse('2026-11-06T00:00:00Z')}
  const signed=value=>{const body=Buffer.from(JSON.stringify(value));return [body,Buffer.from(sign(null,body,privateKey).toString('base64')+'\n')]}
  const check=(value=manifest,changes={})=>verifiedSoftwareRelease(...signed(value),{...options,...changes})
  return {source,artifact,manifest,options,signed,check}
}
