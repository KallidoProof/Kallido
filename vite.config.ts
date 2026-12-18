import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { sentryVitePlugin } from "@sentry/vite-plugin";

import type { PluginObj } from "@babel/core";
import { faqStructuredData } from "./client/src/lib/home-faq";

function omitTestIds(): PluginObj {
  return {
    name: "omit-test-ids",
    visitor: {
      JSXAttribute(attribute) {
        if (attribute.node.name.name === "data-testid") attribute.remove();
      },
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: "production-jsx-attributes",
      apply: "build",
      api: { reactBabel(options: { plugins: unknown[] }) { options.plugins.push(omitTestIds); } },
    },
    {
      name: "home-faq",
      transformIndexHtml(html) {
        return html.replace("<!-- home-faq -->", () =>
          `<script type="application/ld+json">${JSON.stringify(faqStructuredData())}</script>`);
      },
    },
    ...(process.env.SENTRY_AUTH_TOKEN && process.env.VITE_SENTRY_DSN
      ? [
          sentryVitePlugin({
            authToken: process.env.SENTRY_AUTH_TOKEN,
            org: process.env.SENTRY_ORG,
            project: process.env.SENTRY_PROJECT,
            telemetry: false,
          }),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
