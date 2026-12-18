import * as Sentry from "@sentry/node";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? "development",

    sampleRate: 1.0,

    tracesSampleRate: 0,

    initialScope: {
      tags: {
        service: "kallido-api",
        runtime: "node",
      },
    },
  });
} else {
  console.info("[sentry] SENTRY_DSN not set — error monitoring disabled");
}

export { Sentry };
