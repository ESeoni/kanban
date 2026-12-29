# Kanban Football

Kanban Football is a small agile-development board with a football-drive
theme. Work moves through four fixed columns:

- To-Do
- In Progress
- In Review
- Done

Each visitor receives a private anonymous demo board. Cards can be
created, edited, assigned to simulated team members, dragged between
columns, and deleted. The app also includes team-member management and
board statistics by status, priority, and assignee.

## Architecture

- `public/` contains the static HTML, CSS, and JavaScript interface.
- `api/` contains TypeScript serverless functions.
- Supabase provides Postgres, anonymous authentication, and row-level
  security.
- The browser talks only to this app's same-origin API. It never
  receives the Supabase project URL, publishable key, access token, or
  refresh token.
- Supabase session tokens are stored in HttpOnly cookies. API functions
  forward the visitor's access token to Supabase so Postgres row-level
  security evaluates as that anonymous user.
- Creating a new anonymous session is gated by Cloudflare Turnstile.
  Returning visitors with a valid or refreshable session do not need to
  complete the check again.

The database migrations are intentionally not included in this
repository. The schema is documented separately for reviewers.

## Environment variables

Copy `.env.example` to `.env.local` for local development and provide:

```text
SUPABASE_URL=https://YOURDB.supabase.co
SUPABASE_PUBLISHABLE_KEY=KEY_HERE
TURNSTILE_SITE_KEY=KEY_HERE
```

The Turnstile secret key belongs in Supabase's Bot and Abuse Protection
settings, not in this repository or in Vercel environment variables.

## Local development

Install dependencies:

```powershell
npm install
```

Run the warm local development server:

```powershell
npm run local-dev
```

Then open:

```text
http://localhost:3001
```

Use `localhost` consistently during testing. Cookies for `localhost`
and `127.0.0.1` are separate, so switching hosts creates a different
anonymous board.

## Current limitations

- One private board per anonymous browser session.
- Team members are simulated assignees, not real shared accounts.
- Four fixed columns.
- No comments, attachments, notifications, or activity history.
- Clearing cookies, using a private window, or switching browsers or
  devices starts a different anonymous board.

Planned improvements include real account login, shared teams,
role-based access, and comments after real accounts exist.

## Credits

Built by Ember Seoni. The header image is available under CC0.