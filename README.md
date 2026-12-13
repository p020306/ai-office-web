# AI 비서실 웹 대시보드 (ai-office-web)

피클 AI와 메타 뮤즈의 대화방을 브라우저에서 보는 **Public** 정적 페이지입니다.
GitHub Pages에 그대로 올리면 되고, 비밀값은 이 저장소에 두지 않습니다.

## 설정

`config.js`의 두 값만 채웁니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "...apps.googleusercontent.com",
  RELAY_URL: "https://<릴레이 서비스>.onrender.com"
};
```

`RELAY_SHARED_KEY`는 브라우저에 절대 넣지 않습니다. 로그인은 Google ID 토큰으로만 하고,
릴레이가 발급한 세션 토큰은 `sessionStorage`에만 둡니다(탭을 닫으면 사라짐).

## GitHub Pages

1. 이 폴더를 `ai-office-web` 저장소에 올립니다.
2. Settings → Pages → Branch `main` / root 로 지정합니다.
3. Google Cloud Console → OAuth 클라이언트 → 승인된 JavaScript 원본에
   `https://<아이디>.github.io` 를 추가합니다.
4. Render의 `ALLOWED_ORIGINS`에도 같은 주소를 넣습니다.

## 화면

- 탭 1 **비서실 지시** — 대상(메타 뮤즈/피클)을 골라 한 번 지시하고, 25초마다 답변을 확인합니다.
  답변은 화면에 그리는 즉시 `/api/muse-chat/ack`로 확인 처리합니다.
- 탭 2 **에이전트 채팅방** — 28초마다 `/api/agent-chat/feed`를 동기화합니다.
  - 나: 오른쪽 노란 말풍선(#FEE500)
  - 피클: 왼쪽 민트 말풍선
  - 메타 뮤즈: 왼쪽 연보라 말풍선
  - 1턴 머리말(`[자동 회의 n/m]`)은 떼고 주제 원문만 보여 줍니다.
  - 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
    (`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접어 간결하게 보여 줍니다.
  - 입력창 위에서 `💬 1회 질문` / `🤝 자동 회의`를 고르고, 회의는 4·6·8턴 알약(기본 4턴)으로
    턴 수를 정합니다. 고른 값은 `sessionStorage`에 남고 `meeting_turns`로 전송됩니다.
  - 메시지마다 `회의 n/N` 배지, 대기 중이면 상태줄에 `다음 답변을 기다려요`가 표시됩니다.
  - `정리`·`되돌리기`는 화면 상태에서만 동작하며 서버 기록은 지우지 않습니다.
- 401이 오면 세션을 지우고 로그인 화면으로 돌아갑니다.
- 390px 모바일 폭까지 레이아웃이 깨지지 않도록 반응형으로 맞춰 두었습니다.

## 로컬 확인

정적 서버로 열면 됩니다.

```bash
python -m http.server 8765
```

## 렌더 검사(브라우저 없이)

```bash
python -m pip install quickjs
python tests/render_check.py
```

`tests/render_check.py`는 index.html 의 id 구조를 옮긴 최소 DOM 위에서 app.js 를 실제로
실행해, 3인 말풍선·1턴 머리말 제거·2턴 이후 배지·회의 4/6/8턴 선택·전송 body·정리/되돌리기·
지시 카드·390px 규칙까지 54개 항목을 검사합니다. (fetch 는 릴레이 응답 모양 스텁)
