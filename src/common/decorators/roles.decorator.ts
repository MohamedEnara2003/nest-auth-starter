
import { Reflector } from '@nestjs/core';
import { SystemRoleEnum } from '../enums/roles.enum.js';


export const Roles = Reflector.createDecorator<SystemRoleEnum[] | SystemRoleEnum>();


