/**
 * Shared exclusion markers for isolated research-assessment runs in the content-job ledger.
 *
 * These checks use only ordinary pre-migration columns (`stage`, `occurrence_key`). Either
 * marker alone identifies an assessment run, so ordinary paths never need a proposed assessment
 * column and an assessment row cannot leak into generic claim, hold, recovery, dispatch or
 * operator projections.
 */
export const RESEARCH_ASSESSMENT_STAGE_PREFIX = "research_assessment_" as const;
export const RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX = "research_assessment:" as const;

const SQL_ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** JavaScript twin of `genericRunMarkersSql`, true for assessment rows by either marker. */
export function isAssessmentRun(run: { stage: string; occurrenceKey: string }): boolean {
  return (
    run.stage.startsWith(RESEARCH_ASSESSMENT_STAGE_PREFIX) ||
    run.occurrenceKey.startsWith(RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX)
  );
}

/**
 * SQL predicate true only for ordinary generation rows. Pass the query's table alias when
 * `content_job_runs` is joined or aliased; the alias must be a simple SQL identifier.
 */
export function genericRunMarkersSql(alias?: string): string {
  if (alias !== undefined && !SQL_ALIAS.test(alias)) {
    throw new RangeError(`invalid content-job run alias: ${alias}`);
  }
  const prefix = alias ? `${alias}.` : "";
  return `${prefix}stage NOT GLOB '${RESEARCH_ASSESSMENT_STAGE_PREFIX}*' AND ${prefix}occurrence_key NOT GLOB '${RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX}*'`;
}
