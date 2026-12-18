# Vercel generation records

With a test account and `KALLIDO_API_KEY` set, run
`node --import tsx npm-sdk/examples/vercel-ai-nextjs/main.ts` from the repository root.
This submits two records and prints a count after verifying both receipts.
The SDK test suite runs the same check against local replies.

The standalone script imports the SDK source. In an installed application use
`kallido` and `kallido/vercel`. The Next.js handler in `nextjs-route.ts` also needs
`ai`, `@ai-sdk/openai` and a server-side OpenAI key. POST a JSON object with a
`prompt` string to receive the generated text and its record.
