import BotForm from "../_components/BotForm";

export default function EditBotPage({ params }) {
  return <BotForm botId={params.id} />;
}
