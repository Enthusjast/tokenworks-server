"""Keep libvips' bundled GLib separate from Electron's system GLib.

Two layouts reach the packaged runtime:
- DSH 0.2.2 and earlier ship sharp as split `@img` packages, whose libvips exports the bundled
  GLib symbols. Rename them so Electron's system GLib wins the lookup.
- DSH 0.3 ships the `@janhapke/sharp-electron` distribution, whose libvips is already built with a
  private GLib and exports no `g_`/`glib_`/`gobject_` symbols. Verify that and leave the files alone.
"""
import json
import pathlib
import subprocess
import sys
import tempfile

root = pathlib.Path(sys.argv[1]) / "node_modules"


def split_packages(img):
    """The pinned `@img` libraries; the versions guard the review."""
    packages = (("sharp-libvips-linux-x64", "1.3.4", "lib/libvips-cpp.so.8.18.7"),
                ("sharp-linux-x64", "0.35.5", "lib/sharp-linux-x64-0.35.5.node"))
    for name, version, _ in packages:
        manifest = json.loads((img / name / "package.json").read_text())
        if manifest["version"] != version:
            raise ValueError(f"Review Linux GLib isolation for {name} {manifest['version']}")
    return [img / name / filename for name, _, filename in packages]


ELECTRON_SHARP = "@janhapke/sharp-electron"


def electron_distribution(sharp):
    """The sharp-electron bundled libvips and native addon.

    The published package carries every platform; Linux x64 lives under
    `linux-x64/sharp/`, next to the addon whose RPATH is `$ORIGIN`, so search the package
    instead of assuming a fixed depth.
    """
    libvips = sorted(sharp.rglob("libvips-cpp.so.*"))
    addon = sorted(sharp.rglob("sharp-linux-x64-*.node"))
    if len(libvips) != 1 or len(addon) != 1:
        raise ValueError(f"Review Linux GLib isolation for {sharp}: expected one libvips and one native addon, "
                         f"found {[str(path.relative_to(sharp)) for path in libvips + addon]}")
    return libvips + addon


def runtime_libraries(root):
    """The libraries the packaged tree actually loads: Electron sharp wins when it is present."""
    sharp = root / "sharp"
    manifest = sharp / "package.json"
    if manifest.is_file():
        metadata = json.loads(manifest.read_text())
        if metadata.get("name") == ELECTRON_SHARP:
            return electron_distribution(sharp)
    return split_packages(root / "@img")


libraries = runtime_libraries(root)

with tempfile.TemporaryDirectory(prefix="tokenworks-elf-tools-") as tools:
    subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                    "--only-binary=:all:", "--no-deps", "--require-hashes", "--target", tools,
                    "-r", str(pathlib.Path(__file__).with_name("linux-elf-requirements.txt"))], check=True)
    sys.path.insert(0, tools)
    import lief

    for path in libraries:
        binary = lief.ELF.parse(str(path))
        symbols = [symbol for symbol in binary.dynamic_symbols
                   if symbol.name.startswith(("g_", "glib_", "gobject_"))]
        if not symbols:
            print(f"{path.name} exports no bundled GLib symbols")
            continue
        for symbol in symbols:
            symbol.name = "tokenworks_vips_" + symbol.name
        binary.write(str(path))
        print(f"Isolated {len(symbols)} GLib symbols in {path.name}")
