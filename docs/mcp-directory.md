# Listing Nomos in Claude's connector directory

Today people add Nomos to Claude by pasting `https://nomos.anasserekysy.com/api/mcp` as a custom connector (the
"Connect to Claude" page in the app shows how). A directory listing would let them find Nomos inside Claude instead.

The submission is made by the owner, from Claude, through the developer portal (claude.ai/directory/manage). It
needs a paid Claude plan. Anthropic reviews it; read the current requirements and review criteria in Claude's
connector docs before submitting, they change.

## What is ready

- [x] Remote MCP server over HTTPS, Streamable HTTP: `https://nomos.anasserekysy.com/api/mcp`
- [x] OAuth 2.1 sign-in: discovery documents, dynamic registration, PKCE, metadata documents (verified Claude apps)
- [x] Every tool has a title, a description and safety annotations (read-only or not, never destructive)
- [x] Ready-made prompts: Monthly summary, Who's late?, Draft a quote
- [x] Public privacy page: `https://nomos.anasserekysy.com/privacy`
- [x] A help page for users: "Connect to Claude" in the app
- [x] Tested end to end with the official MCP client, and as a custom connector in Claude

## What the owner still has to do

- [ ] A contact email for the listing and the privacy page: set `CONTACT_EMAIL=you@example.com` in the server's
      `.env` and redeploy (until then the privacy page points to the GitHub project)
- [ ] Test every tool once more with the MCP Inspector and as a custom connector, as the portal asks you to confirm
- [ ] A short description, a logo and 3 example prompts for the listing (use the ones on the "Connect to Claude"
      page)
- [ ] A test account with sample data for the reviewers: run `node load/demo.mjs <email>` on a fresh account
- [ ] Accept the directory policy and terms in the portal, then submit

## Tools

| Tool                 | What it does                                          | Changes data |
| -------------------- | ----------------------------------------------------- | ------------ |
| list_companies       | The companies the account can use                     | No           |
| get_overview         | Cash in, invoiced, still owed, most overdue           | No           |
| list_invoices        | Invoices and credit notes, filter by status or search | No           |
| get_invoice          | One invoice with lines, totals and payments           | No           |
| list_quotes          | Quotes, filter by status or search                    | No           |
| get_quote            | One quote with lines and totals                       | No           |
| search_clients       | Clients by name                                       | No           |
| list_products        | Saved products and prices                             | No           |
| create_client        | Adds a client                                         | Yes          |
| create_product       | Adds a product or service                             | Yes          |
| create_draft_quote   | Creates a draft quote                                 | Yes (draft)  |
| create_draft_invoice | Creates a draft invoice                               | Yes (draft)  |
| update_draft_quote   | Changes a draft quote                                 | Yes (draft)  |
| update_draft_invoice | Changes a draft invoice                               | Yes (draft)  |

Nothing issues, sends, deletes or records a payment: those stay in the app.
