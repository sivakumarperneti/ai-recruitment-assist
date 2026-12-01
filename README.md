# TalentLens recruiter workspace

## Architecture

This application uses Cloudflare Pages for the static UI and Pages Functions for protected server-side APIs. D1 stores candidate details, resumes, job descriptions, and AI analysis. Gemini is the primary AI provider; OpenAI is an optional fallback. Provider credentials are never placed in the browser or committed to this repository.

## Deploy on Cloudflare Pages

1. In Cloudflare, create a Pages project connected to this GitHub repository. Use the root directory, no build command, and `.` as the output directory. Ensure Functions are enabled (the `functions/` directory is at the repository root).
2. Create a D1 database named `talentlens-candidates` and apply `migrations/0001_init.sql` to both local/preview and production databases as applicable. Set the actual database ID in `wrangler.toml` and keep the binding name `DB`.
3. Set Pages environment secrets for **both Preview and Production** as needed:
   - `APP_TOKEN`: long random private token used by this single-user prototype to protect all API access. Generate one locally, e.g. `openssl rand -hex 32`. Do not commit it. The page asks for this token and keeps it only in the current tab's `sessionStorage`.
   - `GEMINI_API_KEY`: Google AI Studio API key.
   - `OPENAI_API_KEY`: optional backup provider key; only called when Gemini is absent or fails.
   - Optional `GEMINI_MODEL` (defaults to `gemini-2.5-flash`), `OPENAI_MODEL` (defaults to `gpt-4o-mini`), and `OPENAI_API_URL` (defaults to OpenAI chat completions endpoint).
4. Configure the Pages D1 binding `DB` for the deployment. In Cloudflare Pages project settings, add D1 database binding name `DB` and select the created database. Ensure this matches `wrangler.toml`.
5. Deploy/redeploy. Open the Cloudflare Pages URL, click **API access**, and enter the same `APP_TOKEN` value. The token is not the Gemini or OpenAI key.
6. Run a test JD and candidate using synthetic data, then test history reload and delete. Verify the Cloudflare Function logs do not expose secrets or candidate text.

### Local development

Install Wrangler, configure the D1 database ID and secrets locally using `.dev.vars` (never commit that file), then run `npx wrangler pages dev . --d1 DB=<database-name>` or use the Cloudflare Pages local development workflow. Apply migrations with `npx wrangler d1 migrations apply talentlens-candidates --local` and `--remote` for production.

## Privacy and access control

The single shared `APP_TOKEN` is a basic gate suitable only for a personal prototype. It is not multi-user authentication, role-based access, or an audit system. Anyone who obtains the token can read/delete candidate records. For team or production use, add Cloudflare Access/identity authentication, authorization, retention/deletion policies, backups, audit logs, and obtain appropriate candidate consent. D1 data is not stored in GitHub. Avoid committing resumes, API keys, `.dev.vars`, or database exports.

AI requests send the JD and resume text to Gemini and, if configured, OpenAI as fallback. Review each provider's data terms and retention settings before using personal data. The page never attempts to scrape Naukri or LinkedIn or collect login credentials; use official APIs/partner integrations only where you have authorization. Manual profile text paste and a reference URL are supported.

## Resume parsing

PDF selectable text and DOCX text are parsed locally in the browser. Scanned PDFs fall back to Tesseract.js OCR rendered page by page in-browser; image resumes also use local OCR. OCR accuracy varies. Legacy binary `.doc` is not supported; convert it to PDF or DOCX first. Parsing libraries are loaded from public CDNs.

## Limitations

AI output is structured and evidence-oriented but may still be incorrect. Scores are suggestions, not hiring decisions. Review skill evidence and all candidate data manually; do not use protected/sensitive characteristics.
