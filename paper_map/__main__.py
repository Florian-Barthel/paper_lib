import argparse
import threading
import webbrowser

import uvicorn


def main() -> None:
    ap = argparse.ArgumentParser(description="Paper Lib: read research papers with their cited works in the margin.")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    url = f"http://{args.host}:{args.port}/"
    if not args.no_browser:
        threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    print(f"Paper Lib running at {url}")
    uvicorn.run("paper_map.server:app", host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
