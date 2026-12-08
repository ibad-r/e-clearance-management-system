import "dotenv/config";
import { employeeDemoEnabled } from "./db/demo/employee-demo-mode";
import { app } from "./app";

const port = Number(process.env.PORT ?? 4000);
const host = employeeDemoEnabled() ? "127.0.0.1" : "0.0.0.0";

app.listen({ port, host }, () => {
  console.log(`E-Clearance API running on port ${port}`);
});
