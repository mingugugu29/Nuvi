# Nuvi(영양제도우미) — RAG + A2UI 챗봇 MVP

대화하면서 필요한 영양소, 먹는 시간, 같이 먹어도 되는지, 제품까지 알려주는 챗봇의 첫 동작 버전(로컬 서버 PoC, 설계안 옵션 C).

## 실행

```bash
cd MR_project/03_개발/mvp_chatbot
npm install
cp .env.example .env     # 키를 넣을 파일 (Windows: copy .env.example .env)
npm start                # http://localhost:8787
npm test                 # 모의 모드 대화 흐름 테스트
```

## API 키 (`.env`에 직접 넣기)

| 키 | 쓰는 곳 | 없으면 |
|----|---------|--------|
| `DEEPSEEK_API_KEY` + `LLM_PROVIDER=deepseek` (현재 기본) | 대화 이해(구조화 추출), 답변 문장 생성 | 모의 모드: 키워드 규칙 + 고정 문구(예시 라벨·직접 입력만) |
| `FOODSAFETY_API_KEY` | 사진에서 읽은 제품명으로 **국내 건강기능식품 신고 정보** 조회 (식품안전나라 Open API, 서비스 I0030) | 국내 DB 조회를 건너뜀 |

- `DEEPSEEK_API_KEY` + `LLM_PROVIDER=deepseek`: 현재 기본 AI(모델 `DEEPSEEK_MODEL`, 기본 `deepseek-flash`). 대화 이해·답변 생성만 되고 **라벨 사진 인식은 안 됩니다**(켜져 있어도 자동으로 꺼짐). `LLM_PROVIDER`를 비우면 Groq 키가 있을 때 Groq가 먼저 선택되므로 꼭 지정하세요. DeepSeek 서버는 중국에 있어 동의 화면에도 "DeepSeek, 중국"으로 표시되며, 건강정보를 해외로 보내는 점을 개인정보 안내에도 반영해야 합니다. 화면 메뉴 → "API 키"에서도 설정할 수 있어요.
- `GROQ_API_KEY`(선택, 대안·사진 인식용): Groq Console에서 발급. 텍스트 모델 `GROQ_MODEL`(기본 `openai/gpt-oss-120b`), 이미지 모델 `GROQ_VISION_MODEL`(기본 `qwen/qwen3.8-27b`, **프리뷰라 갑자기 사라질 수 있음**). 무료·개발자 플랜은 분당·하루 토큰 한도가 낮아(문서에 상충하는 수치 있음) 한도에 걸리면 서버가 규칙·고정 문구로 자동 대체합니다. Groq 문서 기준 입력·출력은 기본적으로 보관하지 않지만 신뢰성·악용 조사용 임시 로그가 최대 30일 남을 수 있어, 계정의 Data Controls에서 Zero Data Retention을 켜는 것을 권합니다.
- `FOODSAFETY_API_KEY`: 식품안전나라 회원가입 → Open API에서 I0030 이용 신청. 응답 필드(PRDLST_NM·BSSH_NM·PRIMARY_FNCLTY·NTK_MTHD·IFTKN_ATNT_MATR_CN)는 공개 샘플로 확인했지만, **제품명 검색 파라미터(`/PRDLST_NM=…`)는 키를 넣은 뒤 실제 응답으로 확인이 필요**합니다.
- `.env`는 git과 앱 번들에 넣지 않습니다(`.gitignore`). 키는 서버에만 있고 브라우저로 내려가지 않습니다.

## 구조

```
public/            웹 클라이언트: 채팅 + A2UI v1.0 렌더러(앱 전용 카탈로그) + 사진 업로드
server/index.js    HTTP 서버 (A2UI 요청-응답 전송)
server/agent.js    대화 흐름: 동의 → 증상 → 프로필 카드 → 현재 복용(사진/직접) → 결과(영양소·시간표·병용) → 제품
server/rules.js    안전 규칙 엔진: KDRI 2025 연령·성별별 기준·상한, 약물 상호작용, 병용, 레드플래그, 임신 상담 모드
server/kb.js       RAG: 근거 문서·시드 데이터와 iHerb 제품 정보 → 분리된 BM25 검색
server/llm.js      공급자 선택(DeepSeek/Groq/모의). llm_groq.js·prompts.js(시스템 프롬프트): 추출(구조화 출력), 답변 생성(근거·확정 사실만), 라벨 판독(비전)
server/products.js 국내 제품 조회(I0030) + iHerb 단일 성분 제품 매칭·예시 라벨
```

- **안전 판단은 규칙 엔진이 결정**하고 LLM은 이해와 말투만 맡습니다. 차단·경고·용량은 LLM이 바꿀 수 없습니다.
- 응급 증상은 규칙으로도 항상 검사합니다(동의 전에도).
- 카드는 A2UI v1.0 메시지(`createSurface`·`updateComponents`, `sendDataModel: true`)로 내려가고, 버튼은 `action`으로 올라옵니다. 화면 오른쪽 위 "개발자 보기"에서 메시지를 볼 수 있습니다.

## 개인정보 (PRD FR-34 v1.0)

- 별도 동의를 받은 뒤에만 대화 원문과 라벨 사진을 선택된 외부 AI 서비스(기본 DeepSeek, 중국. Groq 선택 시 미국)로 보냅니다. 보내기 전에 전화번호·이메일·주민번호를 가립니다.
- 서버는 대화 원문·사진을 디스크에 저장하지 않고(세션 메모리만), 콘솔 로그에는 단계와 이벤트 종류만 남깁니다.
- "대화 지우기"를 누르면 세션 메모리를 지웁니다.

## 배포 (비공개 베타)

일반 공개 서비스가 아니라 **접근 코드가 있는 비공개 베타**입니다. PRD 출시 게이트(전문가 검수, 법규·표시광고 확인, 개인정보 처리방침, Codex 검증)가 아직 끝나지 않았습니다.

- **데이터 번들**: `data/refs`(근거 문서), `data/seed`(시드 JSON), `data/iherb_catalog.json`(제공된 엑셀에서 제품 ID 기준으로 중복 제거한 제품 309개)을 서버가 읽습니다. 제품 정보는 근거 검색과 분리되고 제품 화면의 참고 검색 결과에만 쓰입니다. 원본(MR_project)의 근거·시드가 바뀌면 `npm run sync-data`로 갱신하고, `npm run check-data`로 확인합니다.
- **보호 장치**(`server/guard.js`, 환경변수는 `.env.example` 참고):
  - `ACCESS_CODE` — 코드를 모르면 대화할 수 없습니다. 틀리게 8번 입력하면 15분 잠깁니다.
  - IP별 분당·시간당·사진 한도, 서버 전체 하루 상한(`DAILY_CAP`) — **API 비용이 끝없이 나가지 않게 하는 장치**입니다. Groq Console에서도 사용량·지출 한도를 확인하고 설정하세요.
  - HTTPS 프록시 뒤에서도 출처 검사가 동작합니다(`TRUST_PROXY=1`).
  - API 키 설정 화면(`/api/settings`)은 이 컴퓨터(localhost)에서만 열립니다. 배포 서버에서는 키를 **호스팅 환경변수로만** 넣습니다.
- **인스턴스는 1개**: 대화(세션)가 서버 메모리에 있습니다. 서버를 재시작하면 대화가 사라집니다.
- **Render 예시**: `render.yaml` (미검증). 환경변수 `ACCESS_CODE`, `DEEPSEEK_API_KEY`, `FOODSAFETY_API_KEY`는 대시보드에서 직접 입력합니다.
- **중지·키 교체**: 호스팅 대시보드에서 서비스를 중지하거나 환경변수를 바꾸고 다시 배포합니다. 키가 노출된 것 같으면 DeepSeek(또는 Groq) 콘솔에서 즉시 키를 폐기하세요.
- **테스트**: `npm test` — 대화 흐름 26건(모의 모드) + 사진 보류 6건 + Groq·DeepSeek 연동(가짜 서버) + 배포 보호 장치 13건.
- **공개 저장소 점검**: 이 저장소는 공개입니다. 푸시할 때마다 `scripts/publish-check.js`가 자동으로 돌아 API 키·비밀·이메일·전화번호·PC 경로, 그리고 개인 식별 문구를 찾고 있으면 푸시를 막습니다(`.git/hooks/pre-push`). 개인 식별 문구 목록은 커밋하지 않는 `.publish-denylist`에 있습니다. 수동 실행: `npm run check-publish`. 훅은 로컬 설정이라 새로 clone하면 `.git/hooks/pre-push`를 다시 만들어야 합니다.

## 포트폴리오 시연용 배포 (모의 모드)

포트폴리오 사이트(portfolio_star)의 폰 화면 안에서 Nuvi를 직접 눌러 볼 수 있게 하는 **별도 서비스**입니다. 위 비공개 베타와 섞지 않습니다.

- **AI 키를 넣지 않습니다.** `LLM_PROVIDER=mock`이면 외부 AI를 부르지 않고 규칙과 고정 문구로만 답합니다(대화 흐름은 같고 말투만 단순합니다). 그래서 비용이 들지 않고, 접근 코드 없이 열어 둡니다.
- **다른 사이트 안에 띄우기**는 기본 금지입니다(`X-Frame-Options: DENY`). `FRAME_ANCESTORS`에 적은 사이트만 화면 안에 띄울 수 있습니다(`Content-Security-Policy: frame-ancestors`).
- Render에서 **New → Web Service → 이 저장소** 선택 후:
  - Build `npm ci`, Start `npm start`, 인스턴스 1개, Free
  - 환경변수: `LLM_PROVIDER=mock`, `FRAME_ANCESTORS=https://mingugugu29.github.io`, `TRUST_PROXY=1`, `DAILY_CAP=300`, `NODE_VERSION=22`
  - `ACCESS_CODE`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`는 **넣지 않습니다.** (키를 넣으면 공개 페이지에서 누구나 오너 비용으로 대화하게 됩니다)
- Free 플랜은 한동안 안 쓰면 잠들어서, 첫 접속에 30초~1분 걸릴 수 있습니다.

## 현재 보류 중인 기능 · 아이콘

- **라벨 사진 인식은 보류 중**입니다(기본 꺼짐). 화면의 카메라 버튼·사진 업로드 카드·사진 관련 안내와 동의 문구가 나타나지 않고, 먹는 성분은 직접 입력으로만 받습니다. 다시 켜려면 환경변수 `PHOTO_ENABLED=1`. 보류 상태 테스트는 `npm run test:photo-hold`.
- **아이콘은 [Lucide](https://lucide.dev)** (ISC 라이선스, `public/LICENSE-lucide.txt`)를 `public/icons.js`에 필요한 것만 내장해 씁니다. 이모지는 쓰지 않습니다.

## 아직 아닌 것 (MVP 한계)

- 실제 iHerb 제품 중 단일 활성성분의 1회분·하루 추정량과 상한을 확인할 수 있는 후보만 표시합니다. 혼합물·함량 누락·상한 미설정·약 복용 중인 경우 자동 연결을 보류합니다. 엑셀의 추정량과 현재 iHerb 라벨은 다를 수 있고, 식사량·질환·제품별 적합성은 검증하지 않았습니다. 제휴 링크는 연결되지 않았습니다.
- 상호작용·병용 표는 근거 문서 초안이며 **전문가 검수 전**입니다. 화면에 "예시·검수 전"으로 표시합니다.
- 세션은 메모리에만 있어 서버를 끄면 사라집니다. 로그인·DB 저장·Flutter 앱 연결은 다음 단계입니다.
- API 키를 넣은 실제 LLM·사진 인식 동작은 키를 넣은 뒤 확인이 필요합니다(자동 테스트는 모의 모드만 검증).
