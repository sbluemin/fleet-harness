import type {
  CredentialMethod,
  CreditBalance,
  ProviderBlock,
  ProviderDto,
  ProviderSpend,
  ProviderStatus,
  QuotaScope,
  QuotaSummaryDto,
  QuotaWindow,
  QuotaWindowAmounts,
  QuotaWindowPeriod,
  ResetCredits,
  WindowDurationBasis,
  WindowId,
  WindowStartBasis,
} from "@fleet-console/protocol/features/ai-gateway/shared/quota";

export type {
  CredentialMethod,
  CreditBalance,
  ProviderBlock,
  ProviderDto,
  ProviderSpend,
  ProviderStatus,
  QuotaScope,
  QuotaSummaryDto,
  QuotaWindow,
  QuotaWindowAmounts,
  QuotaWindowPeriod,
  ResetCredits,
  WindowDurationBasis,
  WindowId,
  WindowStartBasis,
};

export interface ProviderSuccess {
  readonly status: "ok";
  readonly method?: CredentialMethod;
  readonly plan?: string;
  readonly cycleDays?: number;
  readonly windows: readonly QuotaWindow[];
  readonly credits?: ResetCredits;
  readonly creditBalance?: CreditBalance;
  readonly fetchedAt: number;
}

export type ProviderResult = ProviderSuccess | ProviderDto;
