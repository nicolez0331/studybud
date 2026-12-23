# Put StudyBud on Render

Two links come out of one site:

- `https://YOUR-SITE.onrender.com/a?p=P1`  version A, with Plan Recovery
- `https://YOUR-SITE.onrender.com/b?p=P1`  version B, plan only

Change `P1` to the tester's code. The link decides the version; testers can't switch it.

## Steps

1. On github.com create a new **private** repository. Choose *uploading an existing file* and drag in everything **inside** this folder (`src`, `public`, `package.json`, `render.yaml`, ...), not the folder itself. Commit.
2. On render.com choose **New > Web Service**, connect GitHub and pick the repository.
3. Settings, if Render doesn't fill them in:
   - Language: **Node**
   - Build command: `npm ci --include=dev && npm run build`
   - Start command: `npm start`
   - Instance type: **Free**
4. Deploy, then open `/a` and `/b` on your phone.

## AI chat: testers use their own key

In the app: **Settings > AI assistant** (also the last setup step). Pick the provider, paste the key, press **Save and test**. It is saved in that browser and works for both `/a` and `/b`. Zhipu, DeepSeek and Qwen are supported.

The key passes through this site's server on its way to the provider. The server doesn't store or log it. Ask every tester to use the same provider and model, and the same one for both versions.

You don't need to add any key in Render. (To share one key instead, add `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` under Environment. Never put a key in GitHub.)

## Good to know

- A free Render site falls asleep after 15 minutes without visitors, and the next visit takes about a minute. Open the link shortly before each session.
- Each tester's data stays in their own browser. They should use the same phone and browser on both days, not a private window.
- A and B keep separate data. The second link copies the tester's classes and settings from the first, but not the tasks.
- Activity log: Settings > Your data > Activity log (CSV). Do this once for each version.
