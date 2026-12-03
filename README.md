# MU Admissions Voice Agent

**Admissions, in every student's language.**

An AI voice agent that calls prospective students for Masters' Union and talks to them in their own language: Kannada, Telugu, Tamil, Malayalam, Hindi, English and more. It answers only from the college's real documents, saves interested students as leads, books a callback with a human counsellor when needed, and logs every conversation on a simple dashboard for the admissions team.

> Student project by [Gagana Jain](https://www.linkedin.com/in/gagana-jain) (PGP Applied AI & Agentic Systems, Masters' Union). Not an official Masters' Union product.

**Demo video:(https://drive.google.com/drive/folders/1KC-evTXxThb6Ce3GW3GZphAUMQqoDTQw) 

---

## The problem

Admissions counsellors make 100–150 calls a day, and only about half connect. Almost all of those calls happen in English or Hindi. Students and parents who are more comfortable in Telugu, Tamil or Kannada often don't say no. They say "I'll call back" and never do.

That isn't a lack of interest. It's a language gap.

## What it does

- **Calls students in their language.** Add a student on the dashboard, pick a language, press **Call now**. The first line they hear is in that language.
- **Answers incoming calls too.** Students can call the agent's number and ask anything, switching language mid-call.
- **Only says what's true.** Fees, hostel, eligibility, scholarships, placements and deadlines come from `knowledge.json`, built from MU's brochure and hostel documents. If the answer isn't there, it doesn't guess: it books a human callback.
- **Saves leads.** Name, course, interest (hot / warm / cold), language and notes.
- **Books callbacks.** When a student asks for a person, it shows up under *Callbacks to make* with the time they asked for.
- **Logs every call.** Who, when, language, length, a summary, and the full conversation in the original language with English alongside. Downloadable as CSV, and saved as text files.
- **Stays safe.** Says it's an AI, never takes payments, OTPs or ID numbers, never promises a seat.

## How it works

```mermaid
flowchart LR
    S[Student's phone] <--> N[Sarvam phone number]
    N <--> A["Sarvam Voice Agent<br/>Saaras listens · LLM thinks · Bulbul speaks"]
    A -- "admissions_action tool<br/>get_info · log_lead · book_callback" --> T[Cloudflare tunnel]
    T --> SV[Node.js server]
    SV --> K[(knowledge.json)]
    SV --> L[(leads · callbacks · call log)]
    A -- "end-of-call webhook<br/>transcript + summary" --> T
    SV --> D[Admissions dashboard]
    D -- "Call now (Outbound API)" --> A
```

1. The voice agent runs on **Sarvam Voice Agents**: Saaras for speech-to-text, a Sarvam LLM for reasoning, Bulbul for the voice, across 11 Indian languages.
2. When a student asks something, the agent calls one HTTP tool, `admissions_action`, protected by a secret:
   - `get_info`: scores the question against 23 topics in `knowledge.json` and returns the matching answer (or `NO_INFO`).
   - `log_lead`: saves the student as a lead.
   - `book_callback`: asks a human to call back.
3. A small **Node.js server** (no dependencies) answers that tool, places outgoing calls with Sarvam's Outbound API using a per-language opening line, and receives an end-of-call webhook with the transcript.
4. After each call it prints the conversation, saves a transcript file, and adds a callback or lead from the conversation if the agent forgot to.
5. A **dashboard** in MU's black-and-white style shows leads, callbacks, the call log, the calling list and CSV downloads.

## How I built it

I'm not a full-stack engineer. I built this in a day with Claude as my pair programmer, starting from the ARRC "Build your own J" Sarvam voice-agent kit and reshaping it for admissions:

1. Turned MU's PGP brochure, hostel documents and website into a 23-topic knowledge base.
2. Created the agent on Sarvam, wrote its instructions and gave it one tool.
3. Wrote the server, the tunnel launcher and the dashboard.
4. Added outbound calling with opening lines in 9 languages.
5. Added the call log webhook, transcripts and the callback safety net after testing with friends calling in Kannada and Telugu.

## Repo layout

```
Start-Admissions.bat        start the server + tunnel on Windows (installs Node and cloudflared if missing)
Copy-for-Admissions.bat     copies each value you paste into Sarvam (instructions, tool URL, secret...)
admissions/
  server.js                 the tool, outbound calls, webhook, dashboard API
  start.js                  runs the server and the Cloudflare tunnel, restarts on changes
  setup.js                  creates .env with a fresh secret
  dashboard.html            the admissions team's page
  knowledge.json            the college's facts (the only thing the agent may quote)
  opening-lines.json        first line per language
  agent/                    instructions, tool description and greeting to paste into Sarvam
  .env.example              settings template (copy to .env, never commit .env)
```

## Run it

Full step-by-step setup is in [`admissions/README.md`](admissions/README.md). In short:

1. Windows laptop: double-click **Start-Admissions.bat** and keep the window open. Open http://localhost:3720.
2. Create the agent on [Sarvam Voice Agents](https://indus.sarvam.ai), paste the values from **Copy-for-Admissions.bat**, add the `admissions_action` tool, commit and deploy it on your number.
3. Fill the Sarvam keys in `admissions/.env` to turn on **Call now**.

## Cost

About ₹4 per minute of call (Sarvam agent ₹3.50/min + telephony), plus GST and ₹59 per month for the number.

## Next steps

- Move from the laptop tunnel to a cloud host (Railway) for a permanent address, 24/7. The server already supports `DATA_DIR`, `PUBLIC_URL` and a dashboard login.
- Connect MU's own admissions number and CRM.
- Native-speaker review of every opening line and a larger knowledge base.

## Privacy

Student names, numbers and conversations stay in local files that are excluded from git. Only call people who enquired or applied. Never share your `.env` or tunnel address.
