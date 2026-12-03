# Admissions Voice Agent

An AI caller for a college admissions team, built on the J kit. It calls students in their own language (or picks up when they call), answers only from the college's real information, saves interested students as leads, and books callbacks when a person is needed.

Phone → Sarvam number → Sarvam voice agent (Saaras listens · Sarvam-105B decides · Bulbul speaks) → tunnel → this server → knowledge.json, leads, callbacks

## The files you edit

| File | What it is |
|---|---|
| `knowledge.json` | The college's facts. The agent can only say what is here. Replace every `TO FILL`. Saved changes apply on the next question. |
| `students.csv` | The calling list: name, phone (digits with country code), language, course. |
| `opening-lines.json` | The first sentence each student hears, per language. `{name}`, `{college}` and `{course}` are filled in. Have a native speaker check each one. |

## Setup (about 30 minutes)

1. Double-click **Start-Admissions.bat** (in the folder above). Keep the window open. Open **http://localhost:3720** for the dashboard.
2. Use **Copy-for-Admissions.bat**. When a step says *copy N*, press N there, then Ctrl+V on the Sarvam website.
3. On indus.sarvam.ai: **Build → Agents → Create from scratch**, and name it something like *Admissions*.
   - Instructions: copy 1
   - Variables: add `opening_line`, default value: copy 2
   - Greeting: `{{opening_line}}` (and the same for any greeting translations)
   - Settings: pick a voice. Starting language = the region's main language. Switch language during call **on**. "Hang up after unanswered nudges" **off**. Background sound none.
4. **Tools → Add tool → API / HTTP tool**
   - Name `admissions_action` · Description: copy 3 · When it runs: During call · Method POST
   - URL: copy 4 · Auth: Bearer token, new secret: copy 5
   - Parameters: `action` (text, filled by agent), `input` (text, filled by agent), `caller` (User Identifier)
   - Max wait 10 seconds
5. Press **Test agent** and ask "what are the fees?" in Kannada or Tamil. The question should show up in the dashboard's Live activity.
6. **Commit**, then **Deploy → Phone Numbers →** your number, **Inbound** = this agent and version. Call it from your phone.

## Turn on calling students

From the Sarvam website, fill these in `admissions\.env` and save (the server restarts by itself):
`SARVAM_WORKSPACE_KEY`, `SARVAM_ORG_ID`, `SARVAM_WORKSPACE_ID` (Settings), `APP_ID` (last part of the agent's address while editing it), `APP_VERSION` (the version you deployed), and `AGENT_NUMBER` and `CONNECTION_ID` (Deploy → Phone Numbers).

Then press **Call now** next to your own name on the dashboard, and your phone should ring in your language. **Start calling list** calls everyone still pending, one at a time, but only during calling hours (9:00–20:00 by default, set in `.env`).

Every time you commit a new version in Sarvam, update `APP_VERSION`.

## Call log and transcripts

On the dashboard, click **Copy call log link** and paste it into Sarvam: **Deploy → Inbound → Advanced → Webhook URL**. Outgoing calls send it automatically.

After every call:
- the **Call log** shows who, when, language, length, a summary and the full conversation (original language + English),
- the black window prints the conversation,
- a text copy is saved in `admissions/transcripts/`,
- if the caller asked for a human, or the agent promised a callback, it appears under **Callbacks to make** even if the agent forgot to book it.

The laptop tunnel's address changes whenever the window restarts. When that happens: copy 4, paste it into the tool URL in Sarvam, **Commit**, set the new version on your inbound number, and update `APP_VERSION`.

## Safety built in

- Every tool call needs the password, and only the `/action` address is reachable from the internet. The dashboard only works on this laptop.
- The agent never quotes fees, dates or numbers that aren't in `knowledge.json`. It books a callback instead.
- It says it is an AI, never takes payments, OTPs or ID numbers, and marks "do not call" when asked.
- Only put real students on the list if they enquired or applied. Never share `.env` or the tunnel address.
