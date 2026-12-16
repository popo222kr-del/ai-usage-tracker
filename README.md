# AI 사용량 트래커

Claude · ChatGPT 구독 한도(Pro/Max, Plus) 사용량과 리셋 시간을 PC와 휴대폰에서 한눈에 보는 웹앱(PWA)입니다.

- 대시보드: https://popo222kr-del.github.io/ai-usage-tracker/

## 자동 연동 (PC 크롬 확장 프로그램)
`extension/` 폴더의 크롬 확장 프로그램이 값을 자동으로 모읍니다.

- **Claude**: claude.ai에 로그인되어 있으면 5분마다 사용량(%)과 리셋 시각을 읽어 옵니다. (claude.ai 탭이 열려 있을 때도 갱신)
- **ChatGPT**: chatgpt.com에 로그인되어 있으면 5분마다 사용 한도(5시간·주간 %, 제공되는 경우)를 읽고, 대화 기록으로 휴대폰 앱·웹 등 계정 전체에서 보낸 메시지를 모델별로 셉니다. (임시 채팅은 제외)
- 모은 값은 내 GitHub 계정의 **비공개 Gist**에 올라가고, 휴대폰·PC 대시보드가 1분마다 읽어 옵니다.

### 설치
1. 대시보드 → 설정 → "확장 프로그램 파일(extension.zip)"을 받아 압축을 풉니다.
2. 크롬에서 `chrome://extensions` → 오른쪽 위 **개발자 모드** 켜기.
3. **압축해제된 확장 프로그램을 로드합니다** → 압축을 푼 폴더(`manifest.json`이 보이는 폴더) 선택.
4. 열리는 설정 페이지에서 GitHub 토큰(gist 권한만)을 넣고 저장합니다.
5. 나오는 **QR을 휴대폰 카메라로 찍거나**, **연결 코드**를 대시보드 설정 → 자동 연동에 붙여넣습니다.

### 한계
- PC 크롬이 켜져 있어야 갱신됩니다. Claude는 계정 전체 사용량이라 휴대폰 앱에서 쓴 양도 반영됩니다.
- ChatGPT 메시지 수는 대화 기록 기준이라, 대화를 지우거나 임시 채팅으로 보낸 메시지는 빠집니다.
- claude.ai / chatgpt.com의 비공식 내부 주소를 사용하므로, 사이트가 바뀌면 수정이 필요할 수 있습니다.
- 토큰은 브라우저와 확장 프로그램에만 저장되며, 연결 코드/QR에 토큰이 들어 있으니 공유하지 마세요.

## 바탕화면 위젯 (윈도우 · Rainmeter)
`widget/AIUsage/`는 Rainmeter 위젯입니다. 바탕화면에 고정되어 1분마다 동기화 데이터를 읽어 Claude·ChatGPT 사용률과 리셋까지 남은 시간을 보여줍니다.

1. https://www.rainmeter.net 에서 Rainmeter 설치
2. `ai-usage-widget.rmskin`을 더블클릭해 설치 (안 되면 `ai-usage-widget.zip`을 `문서\Rainmeter\Skins`에 풀기)
3. 위젯 우클릭 → **연결 코드 입력** → 확장 프로그램 설정의 연결 코드 붙여넣기

`AIUsage.ini`는 한글 때문에 UTF-16 LE로 저장되어 있습니다. 고친 뒤에는 `.rmskin`/`.zip`을 다시 만들어 주세요.

## 직접 입력
확장 프로그램 없이도 [값 업데이트](퍼센트)와 [＋1](횟수)로 직접 기록할 수 있습니다. 한도 값은 설정 탭에서 플랜에 맞게 바꾸세요.

## 개발
정적 파일만 있으면 됩니다. `python3 -m http.server` 후 http://localhost:8000
`extension/`을 고치면 `cd extension && zip -r ../extension.zip .`으로 다시 묶어 주세요. (manifest.json이 압축 파일 맨 위에 있어야 함)
