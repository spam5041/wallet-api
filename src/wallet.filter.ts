import { Catch, Logger } from '@nestjs/common';
import type { GqlExceptionFilter } from '@nestjs/graphql';
import { GraphQLError } from 'graphql';

@Catch()
export class WalletFilter implements GqlExceptionFilter {
  catch(error: unknown) {
    if (error instanceof GraphQLError) return error;
    // Avoid logging SQL, connection strings or request arguments.
    Logger.error(
      {
        event: 'wallet_request_failed',
        type: error instanceof Error ? error.name : 'unknown',
      },
      'Wallet',
    );
    return new GraphQLError('Internal error', {
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });
  }
}
