# AI 단톡방 백엔드 (Google Apps Script) — 1분 배포

`Code.gs`는 세 가지 일을 한다.

1. **프록시** — 제미나이 · HASA · 엑사원 호출 대행 (브라우저에서 CORS로 막히는 HASA·엑사원을 대신 불러 줌)
2. **동기화** — Google Sheets `AI_ROOM_DATA` (자동 생성)에 방·메시지 보관 → PC와 폰이 같은 대화를 봄
3. **드라이브 저장** — Google Drive `AI단톡방` 폴더에 `.md` 파일 저장

## 배포 순서

1. <https://script.google.com> → **새 프로젝트** → 이름 `AI 단톡방 백엔드`
2. 편집기의 기본 내용을 지우고 `Code.gs` 전체를 붙여넣기 → 저장(Ctrl+S)
3. **배포** → **새 배포** → 왼쪽 톱니에서 유형 **웹 앱**
   - 설명: `AI 단톡방 프록시`
   - 실행 계정: **나**
   - 액세스: **모든 사용자 (Anyone)**
   - **배포** → 권한 검토 → 허용
4. 나오는 **웹앱 URL**(`https://script.google.com/macros/s/…/exec`)을 복사
5. AI 단톡방 앱 → **설정(⚙)** → **Apps Script 웹앱 URL**에 붙여넣기 → **연결 확인** → **저장**

처음 요청이 들어올 때 Google Drive에 스프레드시트 `AI_ROOM_DATA`(탭 `rooms`, `messages`)와 폴더 `AI단톡방`이 자동으로 만들어진다.

## 선택 사항

- **서버에 키 보관**: 폰에서 키를 따로 입력하지 않아도 되게 하려면 Apps Script 편집기에서 아래를 한 번 실행한다.
  (웹앱 설정의 키가 비어 있을 때만 서버 키를 쓴다.)

  ```js
  function setServerKeys() {
    PropertiesService.getScriptProperties().setProperties({
      GEMINI_API_KEY: '여기에 Gemini 키',
      HASA_OPEN_AI_KEY: '여기에 HASA 키',
      EXAONE_API_KEY: '여기에 EXAONE 키'
    });
  }
  ```

- **appsscript.json**: 스코프를 고정하고 싶으면 프로젝트 설정 → ‘편집기에서 appsscript.json 표시’를 켜고 같은 폴더의 `appsscript.json`으로 바꾼다. (안 바꿔도 Code.gs가 필요한 스코프를 자동 감지한다.)

## 주의

- 웹앱 URL을 아는 사람은 이 프록시를 부를 수 있다. 공개 게시판에 올리지 말 것. (키는 요청에 실어 보내거나 서버에만 보관되므로, 요청에 키가 없으면 남의 키로 대신 불러 주지는 않는다)
- `Code.gs`에는 API 키가 들어 있지 않다. 커밋·공유 시에도 키를 넣지 말 것.
- HASA·엑사원은 응답이 길면 1분 안팎 걸릴 수 있다. 시간 초과가 나면 다시 시도한다.
