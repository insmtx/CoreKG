import type { ReactNode } from "react";
import { Result } from "antd";
import { isFeatureEnabled, type FeatureFlag } from "@/config/features";

export function FeatureGate(props: {
  flag: FeatureFlag;
  children: ReactNode;
  fallback?: ReactNode;
}): ReactNode {
  if (isFeatureEnabled(props.flag)) {
    return props.children;
  }
  return (
    props.fallback ?? (
      <Result status="info" title="该功能在 V3 暂未开放" />
    )
  );
}
