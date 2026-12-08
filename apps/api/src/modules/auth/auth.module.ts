import { Module } from "@nestjs/common";
import { AccountController } from "./account.controller.js";
import { AuthController } from "./auth.controller.js";
import { AuthRepository } from "./auth.repository.js";
import { AuthService } from "./auth.service.js";
import { ProfileService } from "./profile.service.js";
import { SessionGuard } from "./session.guard.js";

@Module({
  controllers: [AuthController, AccountController],
  providers: [AuthRepository, AuthService, ProfileService, SessionGuard],
  exports: [AuthService, SessionGuard],
})
export class AuthModule {}
