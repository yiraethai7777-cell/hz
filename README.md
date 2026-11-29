# 서현봇

카카오톡 관리·게임 봇입니다.

`npm ci && npm run build && npm start`

인증: KAKAO_AUTH_PATH 또는 KAKAO_AUTH_B64. 인증정보는 저장소에 커밋하지 마십시오.

실행 환경은 BOT_DATA_DIR, BOT_DATABASE_URL, BOT_DATABASE_NAME, BOT_DB_TABLE_PREFIX, BOT_WEBSITE, BOT_TEST_ROOMS를 사용합니다. 기존 운영 데이터를 유지하려면 배포 전에 기존 데이터 디렉터리와 데이터베이스 연결, 실제 DB 이름 및 기존 테이블 접두사를 새 환경 변수에 연결해야 합니다. 운영 서버에 자동 배포하지 않습니다.
