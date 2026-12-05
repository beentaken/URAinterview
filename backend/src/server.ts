import { createApp } from "./app";
import { ConfigRepository } from "./db";

const port = Number(process.env.PORT ?? 3001);
const app = createApp(new ConfigRepository());
app.listen(port, () => console.log(`API listening on http://localhost:${port}`));
