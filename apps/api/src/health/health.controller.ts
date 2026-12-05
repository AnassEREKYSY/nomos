import { Controller, Get } from "@nestjs/common";

export interface HealthStatus {
  status: "ok";
  uptimeSeconds: number;
}

@Controller({ path: "health", version: "1" })
export class HealthController {
  @Get()
  check(): HealthStatus {
    return { status: "ok", uptimeSeconds: Math.round(process.uptime()) };
  }
}
