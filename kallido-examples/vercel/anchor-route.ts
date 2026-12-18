import { openai } from "@ai-sdk/openai";
import { generateText, wrapLanguageModel } from "ai";
import { kallidoMiddleware } from "kallido/vercel";

export async function POST(req: Request) {
  const { prompt } = await req.json();
  const kallido = kallidoMiddleware({
    apiKey: process.env.KALLIDO_API_KEY!,
    agentName: "my-nextjs-chatbot",
    rationale: "customer-support",
    metadata: { env: process.env.NODE_ENV },
  });

  const model = wrapLanguageModel({
    model: openai("gpt-4o"),
    middleware: kallido.middleware,
  });

  const { text } = await generateText({ model, prompt });

  return Response.json({ text, record: kallido.records[0] });
}
