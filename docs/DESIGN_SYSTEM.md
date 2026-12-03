# Nuvi 디자인 시스템

Figma 파일 [Nuvi](https://www.figma.com/design/1bdxo7vWSNsCyx1lcSHD30/Nuvi)의 **Design System** 페이지를 코드와 맞춘 기준 문서입니다.
Figma 변수는 코드의 CSS 토큰(`public/tokens.css`)에서 만들어졌고, 이름은 1:1로 대응합니다.

## 구조 (Atomic Design)

| 단계 | 구성 | 코드 |
|---|---|---|
| Foundations | 색(Primitives → Semantic) · Noto Sans KR · Space 4~20 · Radius 8~16/999 · Elevation | `public/tokens.css` |
| Atoms | Button · Chip · Badge · Checkbox · Avatar · Icon · 텍스트 스타일 | `.btn` `.chip` `.grade` `.pchip` `.check` `.av` · Lucide(`public/icons.js`) |
| Molecules | Bubble · TextField · AgentRow · InputBar · ProductCompact · ProductIntake | `.bubble` `.field` `.arow` `.composer` |
| Organisms | NutrientCard · IntakeCautionCard · ResultsOverview · ProductCompare · TimingCard · PairCard · ConsultCard | `.card` `.intake-caution` `.results-overview` `.tbl` `.slot` `.pair` `.consult` `.flag` |
| Templates & Pages | 390px 대화 화면 (시작 → 동의 → 증상 → 기본 정보 → 추천 → 제품 비교 · 안전/상담 상태) | `public/index.html` + `public/app.js`(A2UI 렌더러) |

## 색

원값(Primitives)은 화면에서 직접 쓰지 않고 Semantic 토큰만 씁니다.

| Semantic (Figma) | CSS 토큰 | 기존 별칭 | Primitive | 값 |
|---|---|---|---|---|
| bg/app | `--bg-app` | `--bg` | blue/50 | #EEF5FF |
| bg/surface | `--bg-surface` | `--surface` | white | #FFFFFF |
| bg/soft | `--bg-soft` | `--accentSoft` | blue/100 | #E1EEFF |
| bg/subtle | `--bg-subtle` | — | blue/25 | #F8FBFF |
| text/primary | `--text-primary` | `--ink` | blue/900 | #0B1F3F |
| text/secondary | `--text-secondary` | `--muted` | slate/600 | #4F6280 |
| text/body | `--text-body` | — | slate/800 | #33403A |
| text/on-accent | `--text-on-accent` | — | white | #FFFFFF |
| text/accent | `--text-accent` | — | blue/700 | #084D9C |
| accent/default | `--accent-default` | `--accent` | blue/600 | #0B5BD3 |
| accent/ink | `--accent-ink` | `--accentInk` | blue/700 | #084D9C |
| accent/cyan · sky | `--accent-cyan` · `--accent-sky` | `--cyan` · `--sky` | cyan/400 · sky/300 | #33C2FD · #86D4FE |
| border/default · strong | `--border-default` · `--border-strong` | `--line` · `--line2` | blue/150 · blue/200 | #D3E3F9 · #B6CFF0 |
| status/high (bg·fg·border) | `--status-high-*` | `--highBg` `--high` `--highLine` | red/50·900·200 | #FDECEA · #8F1D14 · #F2B8B0 |
| status/mid | `--status-mid-*` | `--midBg` `--mid` `--midLine` | amber/50·900·200 | #FFF4E0 · #7A4300 · #F0D29A |
| status/info | `--status-info-*` | `--infoBg` `--info` `--infoLine` | indigo/50·900·200 | #E8EEFD · #1E3A8A · #C3D0F7 |

새 코드는 Semantic 이름을 쓰고, 기존 별칭(`--bg`, `--accent` 등)은 호환용으로만 남깁니다.

## 글자 (Noto Sans KR)

| Figma 스타일 | 크기 / 굵기 / 줄간격 | 클래스 |
|---|---|---|
| display/title | 22 / Bold / 135% | `.ts-title` |
| heading/h3 | 17 / Bold / 140% | `.ts-h3` |
| heading/h4 | 15 / Bold / 145% | `.ts-h4` |
| body/default | 14 / Regular / 160% | `.ts-body` |
| body/small | 13 / Regular / 165% | `.ts-small` |
| caption | 12 / Regular / 160% | `.ts-caption` |
| label | 11 / Bold / 140% | `.ts-label` |
| button | 14 / Bold / 120% | `.ts-button` |

## Radius · Spacing · Elevation

- Radius: `--radius-sm/md/lg/xl/2xl/full` = 8 / 10 / 12 / 14 / 16 / 999px
- Spacing: `--space-1`~`--space-8` = 4 / 6 / 8 / 10 / 12 / 14 / 16 / 20px
- Elevation: `--shadow-card`(0 2 10 / 파랑 7%) · `--shadow-surface`(0 2 14 / 파랑 10%). 그림자는 y 오프셋 + 부드러운 블러만 씁니다.

## 아이콘

Lucide 계열 2px 라운드 스트로크, 18~24px (`public/icons.js`, 라이선스 `public/LICENSE-lucide.txt`). 영양제마다 다른 아이콘 배경색은 디자인 토큰이 아니라 **데이터 값**입니다.

## 운영 규칙

- 색·간격·반경을 바꿀 때는 Figma 변수와 `tokens.css`를 **같이** 바꿉니다(한쪽만 바꾸지 않기).
- 새 화면 스타일에 16진수 색을 직접 쓰지 않고 토큰을 씁니다.
- 안전 관련 표시(`status/high` 등)의 색 의미는 바꾸지 않습니다.
