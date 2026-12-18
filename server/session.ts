import session from "express-session";
import connectPg from "connect-pg-simple";
import { logger } from "./logger";

export function getSession() {
  if (!process.env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET environment variable is required but not set. Set it before starting the server.");
  }

  const pgStore = connectPg(session);
  const sessionStore = new pgStore({
    conString: process.env.DATABASE_URL,
    createTableIfMissing: true,
    tableName: "sessions",
  });
  const isProduction = process.env.NODE_ENV === "production";
  logger.info("Session config", { component: "auth", production: isProduction, secure: isProduction });

  return session({
    secret: process.env.SESSION_SECRET!,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: isProduction,
      sameSite: "strict",
      maxAge: 24 * 60 * 60 * 1000,
    },
    rolling: true,
  });
}
