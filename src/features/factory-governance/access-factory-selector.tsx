"use client";

import {
  FactorySelector,
  type FactorySelectorSelection,
} from "@/features/factories/factory-selector";
import { useFactoryManagementLeaveGuard } from "@/features/settings/islands/factory-management-navigation";

/**
 * The Access page's factory picker. Switching factory, or opening "Manage factories", asks before
 * discarding an unsaved member or factory-details edit, with the same dialog Settings uses.
 */
export function AccessFactorySelector(props: FactorySelectorSelection) {
  const { confirmLeave } = useFactoryManagementLeaveGuard();
  function guard(navigate: () => void) {
    if (confirmLeave(navigate)) navigate();
  }
  return <FactorySelector {...props} onManage={guard} onSwitch={guard} />;
}
