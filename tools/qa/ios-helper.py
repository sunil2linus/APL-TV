"""Build and test the four pairing forms without touching iOS build output."""
from pathlib import Path
import runpy
import tempfile

tools = Path(__file__).resolve().parents[1]
stage = runpy.run_path(str(tools / "make-ios.py"))["stage_helper_pages"]
with tempfile.TemporaryDirectory() as out:
    stage(out)
