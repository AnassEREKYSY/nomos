import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { OAuthAccountController, OAuthPublicController } from "./oauth.controller.js";
import { OAuthRepository } from "./oauth.repository.js";
import { OAuthService } from "./oauth.service.js";

@Module({
  imports: [AuthModule],
  controllers: [OAuthPublicController, OAuthAccountController],
  providers: [OAuthRepository, OAuthService],
  exports: [OAuthService, OAuthRepository],
})
export class OAuthModule {}
