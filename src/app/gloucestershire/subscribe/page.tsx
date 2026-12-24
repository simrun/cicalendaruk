import SubscribePage from "@/components/SubscribePage";

export default function Page() {
  return (
    <SubscribePage
      name="Stroud & Gloucestershire"
      regionPath="/gloucestershire"
      calendarName="CI Stroud & Gloucestershire"
      icsHttpsUrl="https://cicalendar.uk/subscribe.ics?gloucestershire=all"
    />
  );
}
