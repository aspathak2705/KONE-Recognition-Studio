"""
Desktop & production server entry point for KONE Recognition Studio.
Supports:
- `--com-worker ...` for isolated PowerPoint COM execution in frozen builds.
- `--host` / `--port` arguments (or HOST/PORT env vars) to launch FastAPI via Uvicorn.
"""

import argparse
import os
import sys
from pathlib import Path

# Ensure backend package directory is on sys.path in both source and frozen modes
if not getattr(sys, "frozen", False):
    backend_dir = str(Path(__file__).resolve().parent)
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == "--com-worker":
        from app.services.pptx_renderer import run_com_worker_cli
        return run_com_worker_cli(sys.argv[2:])

    parser = argparse.ArgumentParser(description="KONE Recognition Studio Backend")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    args = parser.parse_args()

    import uvicorn
    from app.main import app

    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    sys.exit(main())
