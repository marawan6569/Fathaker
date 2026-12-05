# فذكر
فذكر هو موقع إسلامي يهدف إلى تسهيل وتحسين تجربة قراءة واستماع القرآن الكريم على الإنترنت، حيث يقدم الموقع مجموعة متنوعة من الخدمات، مثل البحث عن المتشابهات في القرآن الكريم، وإذاعات مباشرة للقرآن الكريم من مختلف أنحاء العالم، وإمكانية الاستماع والتحميل لتلاوات مختلفة للقرآن الكريم.


# Fathaker
For local setup and the Cloud Run/GCS/Neon migration procedure, see
[deployment/MIGRATION.md](deployment/MIGRATION.md).

Fathker is an online platform that offers various resources related to the Quran, including a database of Quranic repetitions and similarities, live radio stations broadcasting Quran recitations, and tools for reading and listening to the Quran. It provides a user-friendly interface that allows users to easily navigate through the different features and customize their experience. Fathker aims to facilitate Quranic studies and provide a comprehensive resource for anyone interested in learning and exploring the Quran.



## V2 development

The two applications build independently. Start Django from `backend/` or build its image with `docker build -t fathaker:local backend`. Compose remains at the repository root. Set `FATHAKER_SQLITE_FILE` to an existing disposable database for local rehearsals.

From `frontend/` with Node 24.13.0, run `npm ci && npm run check && npm test && npm run build && npm run preview`. The ordinary preview serves the static neutral fixture on loopback. For the private real-content preview, verification commands and measured results, see [Foundation verification](docs/v2/foundation.md). Current checkpoint and scratch locations are in [HANDOFF.md](docs/v2/HANDOFF.md).
