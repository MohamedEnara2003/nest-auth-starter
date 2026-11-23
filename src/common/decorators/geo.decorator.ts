import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import type { IGeoInfo } from '@common/types/geo.model.js';
import { extractGeoInfo } from '@common/helpers/geo.helper.js';

export const Geo = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): IGeoInfo => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    return extractGeoInfo(request);
  },
);
