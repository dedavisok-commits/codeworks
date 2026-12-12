export default function Placeholder({ title, text }: { title: string; text: string }) {
  return (
    <div className="panel"><div className="empty"><h3>{title}</h3><p>{text}</p></div></div>
  );
}
