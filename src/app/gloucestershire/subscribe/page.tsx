import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="Stroud & Gloucestershire"
      regionPath="/gloucestershire"
      calendarName="CI Calendar Stroud & Gloucestershire"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?gloucestershire=all"
    />
  );
}
