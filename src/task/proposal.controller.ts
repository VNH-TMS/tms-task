import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader, ApiQuery } from '@nestjs/swagger';
import { ProposalService } from './proposal.service.js';
import { CreateProposalDto, ReviewProposalDto } from './dto/index.js';

@ApiTags('Task Proposals')
@Controller('tasks/proposals')
export class ProposalController {
  constructor(private readonly proposalService: ProposalService) {}

  @Post()
  @ApiOperation({ summary: 'Create a task proposal' })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 201, description: 'Proposal created' })
  async createProposal(
    @Headers('x-user-id') userId: string | undefined,
    @Body() dto: CreateProposalDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    dto.proposedBy = userId;
    return this.proposalService.createProposal(dto);
  }

  @Get('group/:groupId')
  @ApiOperation({ summary: 'Get proposals for a group' })
  @ApiQuery({ name: 'status', required: false })
  @ApiResponse({ status: 200, description: 'Proposals retrieved' })
  async getProposalsByGroup(
    @Param('groupId') groupId: string,
    @Query('status') status?: string,
  ) {
    return this.proposalService.getProposalsByGroup(groupId, status);
  }

  @Get('user/:userId')
  @ApiOperation({ summary: 'Get proposals by user' })
  @ApiResponse({ status: 200, description: 'Proposals retrieved' })
  async getProposalsByUser(@Param('userId') userId: string) {
    return this.proposalService.getProposalsByUser(userId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get proposal by ID' })
  @ApiResponse({ status: 200, description: 'Proposal retrieved' })
  async getProposalById(@Param('id') proposalId: string) {
    return this.proposalService.getProposalById(proposalId);
  }

  @Post(':id/review')
  @ApiOperation({ summary: 'Review (approve/reject) a proposal' })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Proposal reviewed' })
  async reviewProposal(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') proposalId: string,
    @Body() dto: ReviewProposalDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    dto.reviewedBy = userId;
    return this.proposalService.reviewProposal(proposalId, dto);
  }
}