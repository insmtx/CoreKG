const companyQuota = {
  agent_quota: 0,
  agent_quota_used: 0,
  article_quota: 0,
  article_quota_used: 0,
  disk_quota: 0,
  disk_quota_used: 0,
  employee_quota: 0,
  employee_quota_used: 0,
  qa_quota: 0,
  qa_quota_used: 0,
  is_purchased: true,
  company_quota: 0,
}

export const shellCommands = {
  'status.GetClusterID': async () => '',
  'corekg.GetLicenseInfo': async () => ({
    status: 0,
    valid_days: 0,
    modules: [] as unknown[],
  }),
  'forest.GetCommonInfo': async () => ({ company_quota: { ...companyQuota } }),
  'forest.GetMessageCount': async () => ({ count: 0 }),
  'forest.GetRecommendQuestions': async () => [],
}
