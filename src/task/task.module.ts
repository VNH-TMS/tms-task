import { Module } from '@nestjs/common';
import { TaskController } from './task.controller.js';
import { TaskService } from './task.service.js';
import { GroupTaskController } from './group-task.controller.js';
import { GroupTaskService } from './group-task.service.js';

@Module({
  controllers: [TaskController, GroupTaskController],
  providers: [TaskService, GroupTaskService],
  exports: [TaskService, GroupTaskService],
})
export class TaskModule {}
