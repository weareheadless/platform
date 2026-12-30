import Link from "next/link";
import { marketingHref, marketingQuestionHref, readMarketingQuestions } from "@/lib/marketing-conversation";

export function MarketingConversationEntry({ customerId, siteId, questions }: {
  customerId: string;
  siteId: string | null;
  questions: Awaited<ReturnType<typeof readMarketingQuestions>> | null;
}) {
  return (
    <section className="block" aria-label="Marketing conversation">
      <header className="block-head">
        <h2>Marketing conversation</h2>
        <Link href={marketingHref(customerId, siteId)}>Message your team</Link>
      </header>
      {questions === null ? <p role="status">Marketing questions are unavailable right now.</p>
        : questions.length ? (
          <>
            <h3>Waiting for you</h3>
            <ul>
              {questions.map((question) => (
                <li key={question.id}>
                  <Link href={marketingQuestionHref(customerId, siteId, question.id)}>{question.body}</Link>
                  {" · "}{question.site_id ? `Website: ${question.site_name ?? question.site_id}` : "Whole business"}
                </li>
              ))}
            </ul>
          </>
        ) : null}
    </section>
  );
}
