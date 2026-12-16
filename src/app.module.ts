import { WalletService } from './wallet.service.js';
import { UserService } from './user.service.js';
import { HealthController } from './health.controller.js';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { AppResolver } from './app.resolver.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: false,
      includeStacktraceInErrorResponses: false,
      formatError(error) {
        const code = error.extensions?.code;
        if (typeof code !== 'string' || code === 'INTERNAL_SERVER_ERROR')
          return {
            message: 'Internal error',
            extensions: { code: 'INTERNAL_SERVER_ERROR' },
          };
        return { message: error.message, extensions: { code } };
      },
      plugins: [ApolloServerPluginLandingPageLocalDefault()],
    }),
    PrismaModule,
  ],
  controllers: [HealthController],
  providers: [AppResolver, WalletService, UserService],
})
export class AppModule {}
