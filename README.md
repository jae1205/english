# 토익 650 단어장

1,200단어를 하루 100단어씩 학습하는 웹 앱입니다. 학습은 301번부터 시작하며, 복습과 누적 시험에는 기존 300단어가 포함됩니다.

Python 3으로 단어 데이터와 학습 페이지를 다시 생성하고, Node.js로 학습 흐름을 검사합니다.

```sh
python build.py
node verify-flow.cjs
node verify-sync.cjs
```

Vercel에서는 `public/index.html`이 비밀번호 입력 화면이고, `/study`는 인증된 브라우저에 학습 페이지를 제공합니다. 배포에는 기존 `APP_PASSWORD`와 선택 설정인 `APP_AUTH_SECRET`을 사용합니다.

같은 단어장에 로그인한 기기는 `/api/progress`를 통해 학습 기록을 동기화합니다. Vercel에 `KV_REST_API_URL`과 `KV_REST_API_TOKEN` 또는 `UPSTASH_REDIS_REST_URL`과 `UPSTASH_REDIS_REST_TOKEN`이 필요합니다. 브라우저에도 기록을 저장하며 기존 로컬 서버에서 공부한 기록은 내보내기 메뉴에서 JSON으로 옮길 수 있습니다.
