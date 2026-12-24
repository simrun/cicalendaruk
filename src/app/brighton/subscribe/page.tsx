import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="Brighton"
      regionPath="/brighton"
      calendarName="Brighton Contact Improvisation"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?brighton=all"
    />
  );
}
