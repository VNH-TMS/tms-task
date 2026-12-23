import { Module } from '@nestjs/common';
import { TaskController } from './task.controller.js';
import { TaskService } from './task.service.js';
import { GroupTaskController } from './group-task.controller.js';
import { GroupTaskService } from './group-task.service.js';
import { HierarchyController } from './hierarchy.controller.js';
import { HierarchyService } from './hierarchy.service.js';
import { ProposalController } from './proposal.controller.js';
import { ProposalService } from './proposal.service.js';
import { GroupAccessService } from './group-access.service.js';
import { KeycloakModule } from '../keycloak/keycloak.module.js';
import { GroupEventsSubscriberService } from '../events/group-events.subscriber.js';

@Module({
  imports: [KeycloakModule],
  controllers: [TaskController, GroupTaskController, HierarchyController, ProposalController],
  providers: [
    TaskService,
    GroupTaskService,
    HierarchyService,
    ProposalService,
    GroupAccessService,
    GroupEventsSubscriberService,
  ],
  exports: [TaskService, GroupTaskService, HierarchyService, ProposalService, GroupAccessService],
})
export class TaskModule {}
