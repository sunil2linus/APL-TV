"""Builds Aura TV for iOS (iPhone and iPad): an unsigned .ipa (for SideStore, AltStore, Sideloadly, or resigning).

    npm ci --prefix tools/ios-pairing --ignore-scripts  (once, before staging)
    python tools/make-ios.py --release            stages web assets, helper pages, app icon, and stamps Info.plist
    python tools/make-ios.py --release --build    also runs xcodegen + xcodebuild and packages dist/aura-tv-ios.ipa (macOS)
    python tools/make-ios.py --dev                includes js/dev.local.js and js/keys.local.js (personal builds only)

The app wraps the exact same web codebase (app/) as Android TV / Samsung / LG so every future
change and GitHub OTA update automatically ships to both Android and iOS.
When native Swift files under ios/ change, bump IOS_PACKAGE in tools/make-build.py to match app/fork-version.txt.
"""
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
APP_DIR = os.path.join(ROOT, "app")
IOS_DIR = os.path.join(ROOT, "ios")
IOS_APP_DIR = os.path.join(IOS_DIR, "AuraTV")
WEB_ASSETS = os.path.join(IOS_APP_DIR, "WebAssets")
INFO_PLIST = os.path.join(IOS_APP_DIR, "Info.plist")
ICON_SET = os.path.join(IOS_APP_DIR, "Assets.xcassets", "AppIcon.appiconset")
OUT_DIR = os.path.join(ROOT, "dist")

SKIP_TOP = {"config.xml", "service", "version.json", ".manifest.tmp", "author-signature.xml", "signature1.xml"}


def should_skip(rel, release):
    rel = rel.replace("\\", "/")
    if rel.split("/")[0] in SKIP_TOP or rel.endswith(".wgt"):
        return True
    if rel in ("js/keys.local.js", "js/dev.local.js", "js/keys.example.js", "js/home.js", "js/telugu.js", "js/world.js"):
        return True
    # SF Pro (Apple license) and WAV sounds stay out of release builds; Inter Display (OFL) stays in.
    if release and (
        (rel.startswith("fonts/") and rel.lower().endswith((".otf", ".ttf")))
        or (rel.startswith("sounds/") and not rel.endswith((".css", ".md", ".txt")))
    ):
        return True
    return False


def stage_web_app(release, dev):
    shutil.rmtree(WEB_ASSETS, ignore_errors=True)
    staged_app = os.path.join(WEB_ASSETS, "app")
    os.makedirs(staged_app, exist_ok=True)

    for base, _, files in os.walk(APP_DIR):
        for name in files:
            src = os.path.join(base, name)
            rel = os.path.relpath(src, APP_DIR)
            if should_skip(rel, release):
                continue
            dst = os.path.join(staged_app, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)

    html_path = os.path.join(APP_DIR, "index.html")
    html = open(html_path, encoding="utf-8").read()
    html = re.sub(r'\s*<!-- Samsung API[^>]*-->\s*<script src="\$WEBAPIS/webapis/webapis\.js"></script>', "", html)
    if "$WEBAPIS" in html:
        sys.exit("index.html: Samsung's script line was not found, update tools/make-ios.py")
    open(os.path.join(staged_app, "index.html"), "w", encoding="utf-8", newline="\n").write(html)

    keys_src = os.path.join(APP_DIR, "js", "keys.example.js" if release else "keys.local.js")
    if not os.path.exists(keys_src):
        keys_src = os.path.join(APP_DIR, "js", "keys.example.js")
    shutil.copy2(keys_src, os.path.join(staged_app, "js", "keys.local.js"))

    dev_src = os.path.join(APP_DIR, "js", "dev.local.js")
    if dev and os.path.exists(dev_src):
        shutil.copy2(dev_src, os.path.join(staged_app, "js", "dev.local.js"))
    else:
        open(os.path.join(staged_app, "js", "dev.local.js"), "w", encoding="utf-8", newline="\n").write("/* release build */\n")


def stage_helper_pages(output=WEB_ASSETS):
    helper_dir = os.path.join(output, "helper")
    os.makedirs(helper_dir, exist_ok=True)
    js = (
        "global.APLTV_NO_START = true; var s = require(process.argv[1]); var fs = require('fs'), path = require('path'), out = process.argv[2];"
        "[['en', 'en-US'], ['fr', 'fr-FR'], ['pl', 'pl-PL'], ['it', 'it-IT']].forEach(function (l) {"
        " fs.writeFileSync(path.join(out, 'phone-' + l[0] + '.html'), s.phonePage(l[1], '__APLTV_TOKEN__', true));"
        " fs.writeFileSync(path.join(out, 'expired-' + l[0] + '.html'), s.phonePage(l[1], '', false));"
        " fs.writeFileSync(path.join(out, 'edit-' + l[0] + '.html'), s.editPage(l[1], '__APLTV_TOKEN__', true));"
        " fs.writeFileSync(path.join(out, 'edit-expired-' + l[0] + '.html'), s.editPage(l[1], '', false)); });"
        " fs.writeFileSync(path.join(out, 'yt.html'), s.ytPage());"
        "process.exit(0);"
    )
    subprocess.check_call(["node", "-e", js, os.path.join(APP_DIR, "service", "service.js"), helper_dir])
    pairing = os.path.join(ROOT, "tools", "ios-pairing")
    bundle = subprocess.check_output([
        "node", "-e", "process.stdout.write(require('esbuild').buildSync({entryPoints:['seal.js'],"
        "bundle:true,minify:true,write:false,target:'safari15'}).outputFiles[0].text)"
    ], cwd=pairing, encoding="utf-8")
    license_text = open(os.path.join(pairing, "node_modules", "@noble", "ciphers", "LICENSE"), encoding="utf-8").read()
    for name in (
        "phone-en.html", "phone-fr.html", "phone-pl.html", "phone-it.html",
        "edit-en.html", "edit-fr.html", "edit-pl.html", "edit-it.html",
    ):
        text = open(os.path.join(helper_dir, name), encoding="utf-8").read()
        if '"__APLTV_TOKEN__"' not in text:
            sys.exit(name + ": the code placeholder is missing, update tools/make-ios.py")
        if name.startswith("phone-"):
            if text.count("x.send(JSON.stringify(b))") != 1 or "<script>var K=" not in text:
                sys.exit("Unexpected phone form. Refusing to publish an unprotected form.")
            text = text.replace("<script>var K=", "<script>/*" + license_text + "*/\n" + bundle + "</script><script>var K=")
            text = text.replace("x.send(JSON.stringify(b))", "try{x.send(window.sealSubmission(b))}"
                                "catch(e){$('go').disabled=false;$('msg').textContent='Scan the QR code again or enter details on the device.'}")
            with open(os.path.join(helper_dir, name), "w", encoding="utf-8", newline="\n") as out:
                out.write(text)
    subprocess.check_call(["node", os.path.join(pairing, "test.cjs"), helper_dir])


def generate_app_icon():
    from PIL import Image

    os.makedirs(ICON_SET, exist_ok=True)
    src_path = os.path.join(APP_DIR, "icon-square.png")
    if not os.path.exists(src_path):
        src_path = os.path.join(APP_DIR, "icon.png")
    src = Image.open(src_path).convert("RGBA")
    size = 1024
    # Apple App Icons must be opaque RGB (no alpha channel) or Xcode/sideloaders reject them.
    canvas = Image.new("RGB", (size, size), (6, 7, 11))
    resized = src.resize((size, size), Image.Resampling.LANCZOS)
    canvas.paste(resized, (0, 0), mask=resized.split()[3])
    icon_out = os.path.join(ICON_SET, "AppIcon-1024.png")
    canvas.save(icon_out, format="PNG", optimize=True)

    contents = {
        "images": [
            {
                "filename": "AppIcon-1024.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            }
        ],
        "info": {
            "author": "xcode",
            "version": 1,
        },
    }
    with open(os.path.join(ICON_SET, "Contents.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(contents, f, indent=2)
        f.write("\n")


def read_versions():
    config = open(os.path.join(APP_DIR, "config.xml"), encoding="utf-8").read()
    base_version = re.search(r'<widget[^>]*\sversion="([^"]+)"', config).group(1)
    fork_file = os.path.join(APP_DIR, "fork-version.txt")
    fork_num = open(fork_file, encoding="utf-8").read().strip() if os.path.exists(fork_file) else "1"
    if not fork_num.isdigit():
        fork_num = "1"
    full_version = base_version + "." + fork_num
    return base_version, fork_num, full_version


def stamp_info_plist(base_version, fork_num, full_version):
    if not os.path.exists(INFO_PLIST):
        return
    with open(INFO_PLIST, "rb") as f:
        plist = plistlib.load(f)
    plist["CFBundleShortVersionString"] = base_version
    plist["CFBundleVersion"] = fork_num
    plist["AuraFullVersion"] = full_version
    with open(INFO_PLIST, "wb") as f:
        plistlib.dump(plist, f, sort_keys=False)


def run_logged(cmd, label):
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    lines = []
    for line in proc.stdout:
        sys.stdout.write(line)
        lines.append(line.rstrip("\r\n"))
    rc = proc.wait()
    if rc != 0:
        markers = ("error:", "fatal error:", "Undefined symbols", "ld:", "** BUILD FAILED **", "xcodebuild:")
        matched = [ln for ln in lines if any(m in ln for m in markers)]
        if not matched:
            matched = [ln for ln in lines if ln.strip()][-25:]
        for ln in matched[:40]:
            safe = ln.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
            print(f"::error::[{label}] {safe}", flush=True)
        sys.exit(f"{label} failed with exit code {rc}")


def build_ipa(full_version):
    if sys.platform != "darwin":
        sys.exit("--build requires macOS with xcodegen and Xcode")

    if not shutil.which("xcodegen"):
        sys.exit("xcodegen not found on PATH (brew install xcodegen)")

    spec_path = os.path.join(IOS_DIR, "project.yml")
    run_logged(["xcodegen", "generate", "--spec", spec_path], "xcodegen")

    proj_path = os.path.join(IOS_DIR, "AuraTV.xcodeproj")
    derived_dir = os.path.join(IOS_DIR, "build")
    shutil.rmtree(derived_dir, ignore_errors=True)

    cmd = [
        "xcodebuild",
        "-project", proj_path,
        "-scheme", "AuraTV",
        "-configuration", "Release",
        "-destination", "generic/platform=iOS",
        "-derivedDataPath", derived_dir,
        "CODE_SIGNING_ALLOWED=NO",
        "CODE_SIGNING_IDENTITY=",
        "CODE_SIGNING_REQUIRED=NO",
        "PROVISIONING_PROFILE=",
        "build",
    ]
    run_logged(cmd, "xcodebuild")

    app_bundle = os.path.join(derived_dir, "Build", "Products", "Release-iphoneos", "AuraTV.app")
    if not os.path.isdir(app_bundle):
        sys.exit("Built AuraTV.app not found at " + app_bundle)

    os.makedirs(OUT_DIR, exist_ok=True)
    versioned = os.path.join(OUT_DIR, f"aura-tv-v{full_version}-ios-unsigned.ipa")
    fixed = os.path.join(OUT_DIR, "aura-tv-ios.ipa")
    for p in (versioned, fixed):
        if os.path.exists(p):
            os.remove(p)

    # Preserve symlinks and Unix executable permissions inside the .app bundle.
    payload_root = os.path.join(derived_dir, "ipa_staging")
    payload_dir = os.path.join(payload_root, "Payload")
    shutil.rmtree(payload_root, ignore_errors=True)
    os.makedirs(payload_dir, exist_ok=True)
    subprocess.check_call(["ditto", app_bundle, os.path.join(payload_dir, "AuraTV.app")])
    subprocess.check_call(["ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", payload_dir, versioned])
    shutil.copy2(versioned, fixed)

    sha = hashlib.sha256(open(fixed, "rb").read()).hexdigest()
    with open(os.path.join(OUT_DIR, "SHA256SUMS-ipa.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(f"{sha}  {os.path.basename(versioned)}\n")
    print("package:", versioned, os.path.getsize(versioned), "bytes")
    print("package:", fixed, os.path.getsize(fixed), "bytes")


def main():
    release = "--release" in sys.argv
    dev = "--dev" in sys.argv and not release
    do_build = "--build" in sys.argv
    base_version, fork_num, full_version = read_versions()
    print(f"Aura TV {full_version} for iOS: {'release' if release else ('dev' if dev else 'personal')}")
    stage_web_app(release, dev)
    stage_helper_pages()
    generate_app_icon()
    stamp_info_plist(base_version, fork_num, full_version)
    print(f"staged WebAssets -> {WEB_ASSETS}")
    if do_build:
        build_ipa(full_version)


if __name__ == "__main__":
    main()
