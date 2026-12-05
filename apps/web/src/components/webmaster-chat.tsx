import { sendMessageAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ChatForm } from "@/components/chat-form";
import { Icon } from "@/components/icon";
import type { StoredMessage } from "@/lib/webmaster";

export function WebmasterChat({ customerId, messages }: { customerId: string; messages: StoredMessage[] }) {
  return (
    <section className="panel chat">
      <h2 className="panel-title">
        <Icon name="spark" size={18} /> Your webmaster
      </h2>
      {messages.length === 0 ? (
        <p className="muted">Ask for any change to your pages, words or colours. I prepare it as a preview; nothing goes live until you publish it.</p>
      ) : (
        <ol className="chat-log">
          {messages.map((message) => (
            <li key={message.id} className="chat-msg" data-role={message.role}>
              <p className="chat-body">{message.body}</p>
              {message.cards.length ? (
                <ul className="chat-cards">
                  {message.cards.map((card) => (
                    <li key={`${card.collection}:${card.id}`} className="chat-card">
                      <span className="chat-card-title">{card.title}</span>
                      <span className="pill">Ready to preview</span>
                      {card.previewUrl ? (
                        <a className="btn btn-small" href={card.previewUrl} target="_blank" rel="noreferrer">
                          Preview <span className="btn-arrow"><Icon name="arrow" size={12} /></span>
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      <ChatForm action={sendMessageAction.bind(null, customerId)} />
    </section>
  );
}
