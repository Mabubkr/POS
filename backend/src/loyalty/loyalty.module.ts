import { Global, Module } from '@nestjs/common';
import { LoyaltyController } from './loyalty.controller';
import { LoyaltyPublicController } from './loyalty-public.controller';
import { LoyaltyService } from './loyalty.service';

@Global()
@Module({ controllers: [LoyaltyController, LoyaltyPublicController], providers: [LoyaltyService], exports: [LoyaltyService] })
export class LoyaltyModule {}
