import { Module } from '@nestjs/common';
import { TaskController } from './task.controller.js';
import { TaskService } from './task.service.js';
import { GroupTaskController } from './group-task.controller.js';
import { GroupTaskService } from './group-task.service.js';
import { HierarchyController } from './hierarchy.controller.js';
import { HierarchyService } from './hierarchy.service.js';

@Module({
  controllers: [TaskController, GroupTaskController, HierarchyController],
  providers: [TaskService, GroupTaskService, HierarchyService],
  exports: [TaskService, GroupTaskService, HierarchyService],
})
export class TaskModule {}
