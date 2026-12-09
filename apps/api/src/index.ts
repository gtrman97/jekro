import { createApp } from "./server.ts";
import { pool } from "./db.ts";

const jwtSecret = Buffer.from(process.env.JEKRO_JWT_SECRET ?? "", "utf8");
createApp({ pool, jwtSecret }).listen(3000, "127.0.0.1", () => {
  console.log("Jekro API listening at http://127.0.0.1:3000");
});
