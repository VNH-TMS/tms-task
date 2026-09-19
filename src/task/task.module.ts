import { Module } from '@nestjs/common';
import { TaskController } from './task.controller.js';
import { TaskService } from './task.service.js';
import { GroupTaskController } from './group-task.controller.js';
import { GroupTaskService } from './group-task.service.js';
import { HierarchyController } from './hierarchy.controller.js';
import { HierarchyService } from './hierarchy.service.js';
import { ProposalController } from './proposal.controller.js';
import { ProposalService } from './proposal.service.js';
import { KeycloakModule } from '../keycloak/keycloak.module.js';

@Module({
  imports: [KeycloakModule],
  controllers: [TaskController, GroupTaskController, HierarchyController, ProposalController],
  providers: [TaskService, GroupTaskService, HierarchyService, ProposalService],
  exports: [TaskService, GroupTaskService, HierarchyService, ProposalService],
})
export class TaskModule {}
