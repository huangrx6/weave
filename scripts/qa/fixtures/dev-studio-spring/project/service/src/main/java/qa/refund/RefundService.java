package qa.refund;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class RefundService {
    private final Orders orders;
    private final PaymentGateway pay;

    public RefundService(Orders orders, PaymentGateway pay) {
        this.orders = orders;
        this.pay = pay;
    }

    @Transactional
    public String refund(String orderId, int amount) {
        int available = orders.available(orderId);
        if (amount > available) {
            return "REJECTED";
        }
        return pay.refund(orderId, amount);
    }

    public String refund(String orderId, long amount) {
        return "REVIEW_REQUIRED";
    }
}
