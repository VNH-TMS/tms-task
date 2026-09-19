import { Module } from '@nestjs/common';
import { KeycloakService } from './keycloak.service.js';

@Module({
  providers: [KeycloakService],
  exports: [KeycloakService],
})
export class KeycloakModule {}
