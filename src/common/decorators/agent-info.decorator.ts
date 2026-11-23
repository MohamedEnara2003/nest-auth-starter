// agent-info.decorator.ts
import { FastifyRequest } from 'fastify';
import type { IDeviceInfo } from '../types/device.model.js';

import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { extractDeviceInfo } from '@common/helpers/agent-info.helper.js';

export const AgentInfo = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): IDeviceInfo => {
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    return extractDeviceInfo(req);
  },
);