"""Build the Aura TV SDR output bridge with an installed Android NDK r28c."""
import os
import subprocess
import sys
from pathlib import Path

app = Path(__file__).resolve().parents[1] / "android" / "app"
ndk = Path(os.environ["ANDROID_NDK_HOME"])
host = {"win32": "windows", "linux": "linux", "darwin": "darwin"}[sys.platform] + "-x86_64"
clang = ndk / "toolchains" / "llvm" / "prebuilt" / host / "bin" / ("clang.exe" if os.name == "nt" else "clang")
for abi, target in [("arm64-v8a", "aarch64-linux-android28"), ("armeabi-v7a", "armv7a-linux-androideabi28")]:
    directory = app / "build" / "sdr-libs" / abi
    directory.mkdir(parents=True, exist_ok=True)
    subprocess.run([str(clang), "--target=" + target, "-Os", "-Wall", "-Werror", "-fPIC", "-shared",
                    "-Wl,-z,max-page-size=16384,-z,relro,-z,now,--no-undefined,-soname,libaurasdr.so",
                    str(app / "src/main/cpp/sdr_window.c"), "-landroid", "-lnativewindow", "-o", str(directory / "libaurasdr.so")], check=True)
