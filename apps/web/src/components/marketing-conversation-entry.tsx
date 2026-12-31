import Link from "next/link";
import { CONVERSATION_ROLES } from "@/lib/conversation-roles";
import { marketingHref, marketingQuestionHref, readMarketingQuestions } from "@/lib/marketing-conversation";

export function MarketingConversationEntry({ customerId, siteId, questions, overview = false }: {
  customerId: string;
  siteId: string | null;
  questions: Awaited<ReturnType<typeof readMarketingQuestions>> | null;
  overview?: boolean;
}) {
  return (
    <section className="block" aria-label="Marketing conversation">
      <header className="block-head">
        <h2>{overview ? "Waiting for you" : "Marketing conversation"}</h2>
        {!overview ? <Link href={marketingHref(customerId, siteId)}>Message your team</Link> : null}
      </header>
      {!overview ? <p className="muted small">{CONVERSATION_ROLES.marketing.does}</p> : null}
      {questions === null ? <p role="status">Marketing questions are unavailable right now.</p>
        : questions.length ? (
          <>
            {!overview ? <h3>Waiting for you</h3> : null}
            <ul>
              {questions.map((question) => (
                <li key={question.id}>
                  <Link href={marketingQuestionHref(customerId, siteId, question.id)}>{question.body}</Link>
                  {" · "}{question.site_id ? `Website: ${question.site_name ?? question.site_id}` : "Whole business"}
                </li>
              ))}
            </ul>
          </>
        ) : overview ? <p>No questions are waiting for you.</p> : null}
    </section>
  );
}
