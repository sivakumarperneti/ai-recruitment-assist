# TalentLens for Naukri — Chrome extension

The extension adds a one-click profile evaluation flow to the existing TalentLens Cloudflare Pages app. Paste a job description, open a candidate profile on Naukri, click the extension, and choose **Evaluate this Naukri profile**. It reads visible page text only and calls the existing authenticated `POST /api/analyze` endpoint in candidate mode; it does not save a candidate record to D1.

## Install in Chrome

1. Deploy TalentLens to Cloudflare Pages as described in the repository's main README. Configure `APP_TOKEN` and at least one AI provider secret (`GEMINI_API_KEY` or `OPENAI_API_KEY`).
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this repository's `extension/` directory.
3. Click the TalentLens extension icon. Paste your JD, expand **Connection settings**, enter your Pages deployment base URL (for example `https://your-project.pages.dev`) and the same `APP_TOKEN` configured on the server.
4. Open a candidate profile on `naukri.com`, click the extension, then click **Evaluate this Naukri profile**. On first use, approve the extension's request to connect to that backend origin. The JD, API URL, and token are saved using Chrome's local extension storage.

## Privacy and limitations

- The extension runs only on Naukri pages and reads visible text from the active tab after you click evaluate. It does not read other tabs, interact with Naukri APIs, or automate profile navigation.
- The profile text and JD are sent to your configured TalentLens backend, which sends the text to the configured AI provider. Review your provider's data terms before using real candidate data.
- Configure a trusted backend and keep `APP_TOKEN` private. Chrome local extension storage is not encrypted; remove the token from the popup and revoke/change the server token if the browser profile is shared or compromised.
- The score and recommendation are AI decision support, not a hiring decision. Verify profile evidence and assess candidates fairly; do not use protected characteristics.
- Profile layouts vary. If extraction is incomplete, open the full profile so the relevant text is visible and try again. The extension sends at most 60,000 characters.

This is a Manifest V3 unpacked extension for development; it is not packaged or published to the Chrome Web Store.
