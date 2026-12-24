# AI 단톡방 (ai-room)

제미나이 · HASA(공공 AI Hub · Open AI Service Hub) · LG K-EXAONE을 한 방에서 차례로 토론시키는 웹앱(PWA)입니다.
GitHub Pages 주소: <https://bluefunky83-jpg.github.io/ai-room/>

## 쓰는 법

1. 주소를 열고 위 톱니(설정)에서 API 키를 넣습니다. 키는 **이 브라우저의 localStorage에만** 저장됩니다(코드·저장소·커밋에 키 없음).
   - 제미나이: 키만 넣으면 브라우저에서 바로 호출됩니다(CORS 허용).
   - HASA · 엑사원: 브라우저 직접 호출은 CORS로 막혀 있어 **Apps Script 웹앱 URL**(아래)을 넣어야 합니다.
2. 아래에 주제나 메시지를 보내면 켜 둔 AI들이 **제미나이 → HASA → 엑사원** 순서로 앞사람의 발언을 읽고 답합니다.
3. `@제미나이` · `@HASA` · `@엑사원`처럼 이름을 부르면 그 AI만 답합니다. 위 AI 칩으로 켜기/끄기가 됩니다.
4. `핵심 요약` — 서기(기본 엑사원, 없으면 제미나이·HASA)가 쟁점·결론·할 일로 마크다운 요약을 만듭니다.
5. `.md 저장` — 전체 대화 또는 요약본을 `.md`로 다운로드. Apps Script URL이 있으면 구글 드라이브 `AI단톡방` 폴더에도 저장합니다.
6. `설정 → 모든 방 공통 지침` — 모든 방의 모든 AI 호출과 `핵심 요약`에 함께 붙는 전역 시스템 프롬프트(선택). 이 브라우저의 `localStorage`(`ai_room_global_prompt`)에만 저장되고 저장소·드라이브·공유 시트에는 올라가지 않습니다. 비워 두면 기존과 같이 방별 프롬프트와 기본 역할만 쓰입니다.
7. **파일 첨부** — 입력창 왼쪽 클립 버튼으로 텍스트 파일(`.txt .md .csv .json .log .html .css .js .ts .py`, `text/*`)을 붙일 수 있습니다.
   - 인코딩은 UTF-8을 먼저 엄격하게 읽고 실패하면 EUC-KR(CP949)로 복원해 옛날 한글 `.txt`도 깨지지 않습니다.
   - 본문은 최대 **120,000자**까지 담고(초과 시 앞 120,000자만, 안내 토스트), 입력창 위 칩(`파일명 · N자`)에서 `×`로 제거합니다. 파일만 붙이고 텍스트 없이 보내면 `첨부 파일을 읽고 의견을 말해 줘.`가 붙습니다.
   - 채팅 말풍선에는 `[첨부: 파일명 · N자]` 배지와 접힘 미리보기만 보이고, AI 호출 컨텍스트에는 원문 전체가 들어가 3인방이 글 전체를 읽고 토론합니다.
   - Apps Script `Code.gs` 재배포 없이 시트 동기화도 안전합니다: 메시지를 보낼 때 첨부를 기존 `text` 열 안에 표지와 JSON 헤더로 직렬화하되, Google Sheets 셀 한도(50,000자) 아래인 **45,000자**로 맞춰 넘치면 원문 일부만 동기화하고 `동기화된 일부`로 표시합니다.

### 시스템 프롬프트 결합 순서

AI(제미나이 · HASA · 엑사원) 호출과 `핵심 요약` 모두 아래 순서로 한 시스템 프롬프트에 이어 붙입니다(있는 항목만).

1. `[모든 방 공통 지침]` — 설정의 전역 프롬프트
2. `[방별 시스템 프롬프트]` — 방의 주제·시스템 프롬프트
3. `[기본 역할 설명]` — AI별 역할·규칙(요약은 서기 형식)

프론트엔드에서만 결합하므로 `backend/Code.gs`를 다시 배포하지 않아도 바로 동작합니다.

### PC ↔ 폰 연결 (Apps Script 백엔드 · 1분)

`backend/Code.gs`가 ① HASA·엑사원 프록시 ② Google Sheets `AI_ROOM_DATA` 기반 방/대화 동기화 ③ Drive `AI단톡방` 폴더 `.md` 저장을 합니다.
자세한 순서는 [`backend/DEPLOY.md`](backend/DEPLOY.md)에 있고, 앱 설정창의 `Code.gs 복사` + `1분 배포 안내`에서도 볼 수 있습니다.

## 파일

| 경로 | 설명 |
| --- | --- |
| `index.html`, `css/style.css` | 화면(다크 모드 · 1px 칼각 · 단색 SVG · 글자 배율 100/110/120/130%) |
| `js/store.js` | localStorage 저장, 시간/마크다운 내보내기, 안전한 마크다운 렌더 |
| `js/api.js` | Gemini 직통 호출, Apps Script 프록시 호출, 동기화, 드라이브 저장 |
| `js/app.js` | 방 관리 · 3인방 릴레이 · 요약 · 내보내기 UI |
| `manifest.json`, `sw.js`, `icons/` | PWA(홈 화면에 추가, 오프라인 앱 셸) |
| `backend/Code.gs` | Google Apps Script 백엔드 (키 없음 · 요청마다 키를 받거나 Script Properties 사용) |

## 보안

- API 키는 저장소·코드·드라이브에 적지 않습니다. 브라우저 `localStorage`에만 있고, 호출할 때 쓰는 곳은 AI API(제미나이 직통) 또는 본인 Apps Script뿐입니다.
- Apps Script 웹앱 URL은 아는 사람이 부를 수 있으니 공개하지 마세요.
- 대화·방은 기본적으로 이 기기의 localStorage에만 저장되고, Apps Script URL을 넣은 경우에만 본인 Google Sheets로 동기화됩니다.

## 모델 (2026-12-24 실측 확인)

- Gemini: `gemini-3.1-flash-lite`(기본, 빠름) · `gemini-3.5-flash-lite` · `gemini-3-flash-preview` · `gemini-3.5-flash`
  (`gemini-2.5-flash` 계열은 신규 사용자에게 404)
  - 선택한 모델이 **503(과부하) · 429(한도) · 404** 등으로 실패하면 위 후보 중 아직 쓰지 않은 다음 모델로 자동 폴백합니다(직통·Apps Script 프록시 모두). 실제로 응답한 모델명이 메시지 하단에 기록됩니다. **401/403(키 오류)**은 폴백하지 않고 바로 키 오류를 안내합니다.
- HASA: `gpt-oss-120b`(기본) · `qwen3-next-80b` · `exaone-4.0-32b` · `gemma-4-31b`
- EXAONE: `k-exaone` (추론 강도 `low`/`high`/`max`, 기본 `low`)
