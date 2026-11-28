"""S0 시제품용 로컬 서버. 브라우저가 예전 파일을 캐시에서 읽지 않게 한다.

사용: python serve.py  (http://127.0.0.1:8765/)
"""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # 장면 파일(.sog)은 크고 잘 안 바뀌므로 재검증만 시키고, 나머지는 저장하지 않게 한다.
        self.send_header("Cache-Control", "no-cache" if self.path.split("?")[0].endswith(".sog") else "no-store")
        super().end_headers()


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8765), partial(Handler, directory=HERE)).serve_forever()
