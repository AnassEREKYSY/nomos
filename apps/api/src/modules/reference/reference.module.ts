import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { ReferenceController } from "./reference.controller.js";
import { ReferenceRepository } from "./reference.repository.js";
import { SirenClient } from "./siren.client.js";

@Module({
  imports: [AuthModule],
  controllers: [ReferenceController],
  providers: [ReferenceRepository, SirenClient],
  exports: [ReferenceRepository],
})
export class ReferenceModule {}
