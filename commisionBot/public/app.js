async function loadQueue() {
  const response = await fetch("/api/queue");
  const queue = await response.json();

  const queueBox = document.getElementById("queueBox");
  queueBox.textContent = `Queue: ${queue.current}/${queue.max} slots filled`;

  if (queue.full) {
    queueBox.textContent = "Queue Full: 5/5 slots filled";
    queueBox.classList.add("full");
  } else {
    queueBox.classList.remove("full");
  }
}

loadQueue();

let selectedCategory = "";

const buttons = document.querySelectorAll("[data-category]");
const formTitle = document.getElementById("formTitle");
const resultText = document.getElementById("result");

buttons.forEach(button => {
  button.addEventListener("click", () => {
    selectedCategory = button.dataset.category;

    buttons.forEach(btn => btn.classList.remove("active"));
    button.classList.add("active");

    formTitle.textContent = `Order ${selectedCategory}`;
    resultText.textContent = "";
  });
});

document.getElementById("orderForm").addEventListener("submit", async event => {
  event.preventDefault();

  if (!selectedCategory) {
    resultText.textContent = "Choose a commission type first.";
    return;
  }

  const formData = new FormData();

  formData.append("discordUsername", document.getElementById("discordUsername").value.trim());
  formData.append("robloxUsername", document.getElementById("robloxUsername").value.trim());
  formData.append("category", selectedCategory);
  formData.append("description", document.getElementById("description").value.trim());
  formData.append("budget", document.getElementById("budget").value.trim());
  formData.append("deadline", document.getElementById("deadline").value.trim());

  const files = document.getElementById("referenceFiles").files;

  for (const file of files) {
    formData.append("referenceFiles", file);
  }

  resultText.textContent = "Submitting order...";

  const response = await fetch("/api/order", {
    method: "POST",
    body: formData
  });

  const result = await response.json();

  if (!response.ok) {
    resultText.textContent = result.error || "Something went wrong.";
    return;
  }

  resultText.textContent = `Order submitted! Order #${result.orderId}`;
  loadQueue();

  event.target.reset();
  selectedCategory = "";
  buttons.forEach(btn => btn.classList.remove("active"));
  formTitle.textContent = "Choose a commission type";
});