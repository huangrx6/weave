package qa.refund;

public interface PaymentGateway {
    String refund(String orderId, int amount);
}
